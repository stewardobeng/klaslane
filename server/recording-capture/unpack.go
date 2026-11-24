package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/at-wat/ebml-go/webm"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4/pkg/media/samplebuilder"
)

type unpackedTrack struct {
	Info        trackInfo `json:"track"`
	File        string    `json:"file"`
	FirstUnixNS uint64    `json:"first_unix_ns"`
	LastUnixNS  uint64    `json:"last_unix_ns"`
	FirstRTP    uint32    `json:"first_rtp_timestamp"`
	Samples     int       `json:"samples"`
}

type depacketizer struct {
	output  unpackedTrack
	builder *samplebuilder.SampleBuilder
	writer  webm.BlockWriteCloser
	entry   webm.TrackEntry
}

func newDepacketizer(info trackInfo, file string) (*depacketizer, error) {
	d := &depacketizer{
		output: unpackedTrack{Info: info, File: file},
		entry:  webm.TrackEntry{TrackNumber: 1, TrackUID: 1},
	}
	var codec rtp.Depacketizer
	switch strings.ToLower(info.Codec.MimeType) {
	case "audio/opus":
		channels := info.Codec.Channels
		if channels != 1 && channels != 2 {
			channels = 2
		}
		opusHead := []byte{'O', 'p', 'u', 's', 'H', 'e', 'a', 'd', 1, byte(channels), 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0}
		d.entry.TrackType, d.entry.CodecID = 2, "A_OPUS"
		d.entry.Audio = &webm.Audio{SamplingFrequency: 48000, Channels: uint64(channels)}
		d.entry.CodecPrivate, d.entry.SeekPreRoll = opusHead, 80000000
		codec = &codecs.OpusPacket{}
	case "video/vp8":
		d.entry.TrackType, d.entry.CodecID = 1, "V_VP8"
		codec = &codecs.VP8Packet{}
	default:
		return nil, fmt.Errorf("unpack does not support codec %q", info.Codec.MimeType)
	}
	if info.Codec.ClockRate == 0 {
		return nil, errors.New("track has no RTP clock rate")
	}
	d.builder = samplebuilder.New(256, codec, info.Codec.ClockRate)
	return d, nil
}

func (d *depacketizer) drain(destination string) error {
	for sample := d.builder.Pop(); sample != nil; sample = d.builder.Pop() {
		keyframe := d.entry.TrackType == 2
		if d.entry.TrackType == 1 && len(sample.Data) >= 10 {
			keyframe = sample.Data[0]&1 == 0 && sample.Data[3] == 0x9d && sample.Data[4] == 0x01 && sample.Data[5] == 0x2a
			if d.writer == nil && keyframe {
				d.entry.Video = &webm.Video{
					PixelWidth:  uint64(binary.LittleEndian.Uint16(sample.Data[6:8]) & 0x3fff),
					PixelHeight: uint64(binary.LittleEndian.Uint16(sample.Data[8:10]) & 0x3fff),
				}
			}
		}
		if d.writer == nil {
			if !keyframe {
				continue
			}
			file, err := os.OpenFile(filepath.Join(destination, d.output.File), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return err
			}
			writers, err := webm.NewSimpleBlockWriter(file, []webm.TrackEntry{d.entry})
			if err != nil {
				file.Close()
				return err
			}
			d.writer = writers[0]
			d.output.FirstRTP = sample.PacketTimestamp
		}
		ms := int64(uint64(sample.PacketTimestamp-d.output.FirstRTP) * 1000 / uint64(d.output.Info.Codec.ClockRate))
		if _, err := d.writer.Write(keyframe, ms, sample.Data); err != nil {
			return err
		}
		d.output.Samples++
	}
	return nil
}

func readChunk(path string, track func(trackInfo) (*depacketizer, error), destination string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	reader := bufio.NewReader(file)
	header := make([]byte, 11)
	if _, err := io.ReadFull(reader, header); err != nil {
		return err
	}
	size := binary.BigEndian.Uint32(header[7:])
	if string(header[:7]) != "CLRTP1\n" || size == 0 || size > 64*1024 {
		return errors.New("invalid capture header")
	}
	metadata := make([]byte, size)
	if _, err := io.ReadFull(reader, metadata); err != nil {
		return err
	}
	var info trackInfo
	if err := json.Unmarshal(metadata, &info); err != nil {
		return err
	}
	d, err := track(info)
	if err != nil {
		return err
	}
	var record [12]byte
	for {
		if _, err := io.ReadFull(reader, record[:]); err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
		length := binary.BigEndian.Uint32(record[8:])
		packetSize := length &^ (1 << 31)
		if packetSize == 0 || packetSize > 65_535 {
			return errors.New("invalid capture packet size")
		}
		payload := make([]byte, packetSize)
		if _, err := io.ReadFull(reader, payload); err != nil {
			return err
		}
		if length&(1<<31) != 0 {
			continue
		}
		packet := &rtp.Packet{}
		if err := packet.Unmarshal(payload); err != nil {
			return err
		}
		received := binary.BigEndian.Uint64(record[:8])
		if d.output.FirstUnixNS == 0 {
			d.output.FirstUnixNS = received
		}
		d.output.LastUnixNS = received
		d.builder.Push(packet)
		if err := d.drain(destination); err != nil {
			return err
		}
	}
}

func unpack(source, destination string) error {
	files, err := filepath.Glob(filepath.Join(source, "*.rtp"))
	if err != nil || len(files) == 0 {
		return errors.New("no committed capture chunks")
	}
	if err := os.Mkdir(destination, 0700); err != nil {
		return err
	}
	tracks := make(map[string]*depacketizer)
	var ordered []*depacketizer
	track := func(info trackInfo) (*depacketizer, error) {
		key := fmt.Sprintf("%s:%d", info.SID, info.SSRC)
		if d := tracks[key]; d != nil {
			return d, nil
		}
		d, err := newDepacketizer(info, fmt.Sprintf("track-%03d.webm", len(ordered)+1))
		if err != nil {
			return nil, err
		}
		tracks[key] = d
		ordered = append(ordered, d)
		return d, nil
	}
	defer func() {
		for _, d := range ordered {
			if d.writer != nil {
				_ = d.writer.Close()
			}
		}
	}()
	for _, file := range files {
		if err := readChunk(file, track, destination); err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(file), err)
		}
	}
	var manifest []unpackedTrack
	for _, d := range ordered {
		d.builder.Flush()
		if err := d.drain(destination); err != nil {
			return err
		}
		if d.writer == nil {
			continue
		}
		if err := d.writer.Close(); err != nil {
			return err
		}
		d.writer = nil
		manifest = append(manifest, d.output)
	}
	if len(manifest) == 0 {
		return errors.New("no playable frames in capture")
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(destination, "tracks.json"), data, 0600)
}
