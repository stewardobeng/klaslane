package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

const chunkInterval = 3 * time.Second

type trackInfo struct {
	SID         string                    `json:"sid"`
	Participant string                    `json:"participant"`
	Source      string                    `json:"source"`
	Codec       webrtc.RTPCodecParameters `json:"codec"`
	SSRC        uint32                    `json:"ssrc"`
}

type chunk struct {
	file   *os.File
	writer *bufio.Writer
	path   string
}

type journal struct {
	mu     sync.Mutex
	root   string
	state  string
	chunks map[string]*chunk
}

func (j *journal) append(track trackInfo, received time.Time, packet []byte, senderReport bool) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.state != "recording" {
		return nil
	}
	key := fmt.Sprintf("%s:%d", track.SID, track.SSRC)
	entry := j.chunks[key]
	if entry == nil {
		file, err := os.CreateTemp(j.root, ".chunk-*.tmp")
		if err != nil {
			return err
		}
		id := filepath.Base(file.Name())
		path := filepath.Join(j.root, fmt.Sprintf("%020d-%s.rtp", received.UnixNano(), id[len(".chunk-"):len(id)-len(".tmp")]))
		entry = &chunk{file: file, writer: bufio.NewWriterSize(file, 16*1024), path: path}
		metadata, err := json.Marshal(track)
		if err == nil {
			_, err = entry.writer.WriteString("CLRTP1\n")
		}
		if err == nil {
			err = binary.Write(entry.writer, binary.BigEndian, uint32(len(metadata)))
		}
		if err == nil {
			_, err = entry.writer.Write(metadata)
		}
		if err != nil {
			file.Close()
			os.Remove(file.Name())
			return err
		}
		j.chunks[key] = entry
	}
	var header [12]byte
	binary.BigEndian.PutUint64(header[:8], uint64(received.UnixNano()))
	size := uint32(len(packet))
	if senderReport {
		size |= 1 << 31
	}
	binary.BigEndian.PutUint32(header[8:], size)
	if _, err := entry.writer.Write(header[:]); err != nil {
		return err
	}
	_, err := entry.writer.Write(packet)
	return err
}

func (j *journal) checkpoint(next string) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	for sid, entry := range j.chunks {
		if err := entry.writer.Flush(); err != nil {
			return err
		}
		if err := entry.file.Sync(); err != nil {
			return err
		}
		if err := entry.file.Close(); err != nil {
			return err
		}
		if err := os.Rename(entry.file.Name(), entry.path); err != nil {
			return err
		}
		delete(j.chunks, sid)
	}
	dir, err := os.Open(j.root)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err := dir.Sync(); err != nil {
		return err
	}
	j.state = next
	return nil
}

type control struct {
	State    string `json:"state"`
	Revision uint64 `json:"revision"`
}

func readControl(path string) (control, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return control{}, err
	}
	var command control
	if err := json.Unmarshal(data, &command); err != nil {
		return control{}, err
	}
	switch command.State {
	case "recording", "paused", "stopped":
		return command, nil
	default:
		return control{}, errors.New("invalid capture state")
	}
}

func writeStatus(root string, command control, state string, event bool) error {
	status := struct {
		control
		Status  string    `json:"status"`
		Updated time.Time `json:"updated"`
	}{command, state, time.Now().UTC()}
	body, err := json.Marshal(status)
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(root, ".status-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	_, err = temp.Write(body)
	if event && err == nil {
		err = temp.Sync()
	}
	err = errors.Join(err, temp.Close())
	if err != nil {
		return err
	}
	path := "status.json"
	if event {
		path = fmt.Sprintf("%020d.event.json", status.Updated.UnixNano())
	}
	if err := os.Rename(temp.Name(), filepath.Join(root, path)); err != nil {
		return err
	}
	if !event {
		return nil
	}
	dir, err := os.Open(root)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func followTrack(j *journal, track *webrtc.TrackRemote, publication *lksdk.RemoteTrackPublication, participant *lksdk.RemoteParticipant, media chan<- struct{}, failures chan<- error) {
	info := trackInfo{publication.SID(), participant.Identity(), publication.Source().String(), track.Codec(), uint32(track.SSRC())}
	reportFailure := func(err error) {
		select {
		case failures <- err:
		default:
		}
	}
	publication.OnRTCP(func(packet rtcp.Packet) {
		report, ok := packet.(*rtcp.SenderReport)
		if !ok || report.SSRC != info.SSRC {
			return
		}
		data, err := report.Marshal()
		if err == nil {
			err = j.append(info, time.Now(), data, true)
		}
		if err != nil {
			reportFailure(err)
		}
	})
	for {
		packet, _, err := track.ReadRTP()
		if err != nil {
			if !errors.Is(err, io.EOF) {
				log.Printf("track read ended")
			}
			return
		}
		if packet.Padding && len(packet.Payload) == 0 {
			continue
		}
		data, err := packet.Marshal()
		if err == nil {
			err = j.append(info, time.Now(), data, false)
		}
		if err != nil {
			reportFailure(err)
			return
		}
		select {
		case media <- struct{}{}:
		default:
		}
	}
}

func run(ctx context.Context, root, address, token string) error {
	if root == "" || address == "" || token == "" {
		return errors.New("CAPTURE_DIRECTORY, LIVEKIT_URL, and LIVEKIT_TOKEN are required")
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(root, ".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("capture directory already in use")
	}
	commandPath := filepath.Join(root, "control.json")
	command, err := readControl(commandPath)
	if err != nil {
		return err
	}
	if command.State == "stopped" {
		return writeStatus(root, command, "stopped", false)
	}
	j := &journal{root: root, state: command.State, chunks: make(map[string]*chunk)}
	defer j.checkpoint("stopped")
	media := make(chan struct{}, 1)
	failures := make(chan error, 1)
	type connectionEvent struct {
		generation uint64
		state      string
	}
	link := make(chan connectionEvent, 16)
	var generation uint64
	connected, lastMedia := false, time.Time{}
	var room *lksdk.Room
	tick := time.NewTicker(250 * time.Millisecond)
	defer tick.Stop()
	nextChunk := time.Now().Add(chunkInterval)
	nextJoin := time.Time{}
	lastStatus := time.Time{}
	lastState := ""
	for {
		if room == nil && time.Now().After(nextJoin) {
			generation++
			attempt := generation
			send := func(state string) {
				select {
				case link <- connectionEvent{attempt, state}:
				case <-ctx.Done():
				}
			}
			callbacks := lksdk.NewRoomCallback()
			callbacks.OnTrackSubscribed = func(t *webrtc.TrackRemote, p *lksdk.RemoteTrackPublication, participant *lksdk.RemoteParticipant) {
				go followTrack(j, t, p, participant, media, failures)
			}
			callbacks.OnReconnecting = func() { send("reconnecting") }
			callbacks.OnReconnected = func() { send("connected") }
			callbacks.OnDisconnected = func() { send("disconnected") }
			room, err = lksdk.ConnectToRoomWithToken(address, token, callbacks)
			connected = err == nil
			if err != nil {
				log.Print("LiveKit connection unavailable; retrying")
				nextJoin = time.Now().Add(2 * time.Second)
			}
		}
		select {
		case <-ctx.Done():
			if room != nil {
				room.Disconnect()
			}
			return j.checkpoint("stopped")
		case err := <-failures:
			if room != nil {
				room.Disconnect()
			}
			return err
		case event := <-link:
			if event.generation != generation {
				continue
			}
			connected = event.state == "connected"
			if event.state == "disconnected" {
				room = nil
				nextJoin = time.Now().Add(time.Second)
			}
		case <-media:
			lastMedia = time.Now()
		case now := <-tick.C:
			current, err := readControl(commandPath)
			if err != nil {
				return err
			}
			if current.Revision < command.Revision || (current.Revision == command.Revision && current.State != command.State) {
				return errors.New("capture control revision moved backward")
			}
			changed := current != command
			if changed || !now.Before(nextChunk) {
				if err := j.checkpoint(current.State); err != nil {
					return err
				}
				nextChunk = now.Add(chunkInterval)
			}
			command = current
			state := command.State
			if state == "recording" && (!connected || now.Sub(lastMedia) > 5*time.Second) {
				state = "reconnecting"
			}
			if changed || state != lastState {
				if err := writeStatus(root, command, state, true); err != nil {
					return err
				}
			}
			if changed || state != lastState || now.Sub(lastStatus) >= time.Second {
				if err := writeStatus(root, command, state, false); err != nil {
					return err
				}
				lastStatus = now
				lastState = state
			}
			if command.State == "stopped" {
				if room != nil {
					room.Disconnect()
				}
				return nil
			}
		}
	}
}

func main() {
	if len(os.Args) != 1 {
		if len(os.Args) != 4 || os.Args[1] != "unpack" {
			log.Fatal("usage: capture [unpack CAPTURE_DIRECTORY OUTPUT_DIRECTORY]")
		}
		if err := unpack(os.Args[2], os.Args[3]); err != nil {
			log.Fatal(err)
		}
		return
	}
	// Tokens are passed through the environment and never included in logs.
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Getenv("CAPTURE_DIRECTORY"), os.Getenv("LIVEKIT_URL"), os.Getenv("LIVEKIT_TOKEN")); err != nil {
		log.Fatal(err)
	}
}
