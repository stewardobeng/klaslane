# Cloud recordings and school workspaces

## Record a locally hosted class in LiveKit Cloud

A recording-only profile runs LiveKit Web Egress. The room stays on its assigned meeting server. The cloud browser joins the room as a hidden subscriber and runs Klaslane's recording layout at 1920 × 1080, 30 fps. It uploads video segments to private object storage as it captures them. The publishing worker packages the segments into one MP4. The compression worker then checks whether it can publish a substantially smaller copy.

1. In [LiveKit Cloud](https://cloud.livekit.io/), open a project and copy its project URL, API key, and API secret. Verify the project's Egress concurrency and monthly transcode allowance. One project can record more than one class if its plan permits it. [LiveKit quotas](https://docs.livekit.io/deploy/admin/quotas-and-limits/)
2. Set up a private S3-compatible bucket. The recording credentials need to write, read, list, and delete objects under `chalkline/recordings/`. Keep the bucket private. For a service such as R2, provide its HTTPS S3 API endpoint and the provider's bucket region. [LiveKit storage configuration](https://docs.livekit.io/transport/media/ingress-egress/egress/outputs/#cloud-storage-configurations)
3. In Klaslane, open **Admin → LiveKit hosting and recording → Add cloud recording profile**. Enter a name, the project URL, the LiveKit API credentials, and the bucket credentials. Save the profile.
4. Use **Webhook URL** on that profile. In the matching LiveKit Cloud project, add that URL as a webhook and choose the same signing API key used in Klaslane. Then edit the Klaslane profile and select **Accept new recording jobs**. [LiveKit webhooks](https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/)
5. Under **Assign cloud recording profiles**, choose a classroom and save a profile. Classrooms with no linked profile always use the local LiveKit recorder. Use **Session or meeting** to override the profile for a session in a linked classroom or for a standalone meeting. **Default for standalone meetings without an assigned profile** applies only outside classrooms. The host starts recording from the usual room controls.
6. Verify one short recording with a shared screen and two microphones. Pause, resume, and end the call. Check for one completed MP4 in the session's recordings. The cloud project must be able to reach the public Klaslane recording page and the meeting server's public WebSocket and WebRTC endpoints.

### Run the MP4 publishing worker on a different machine

Build the API image from the same checkout as the deployed Klaslane API. On a separate host or managed container service, start the worker with private network access to Klaslane's PostgreSQL database and outbound access to the recording bucket. Supply the application's `DATABASE_URL` and `JWT_SECRET` through an environment file readable only by the operator, or through the hosting service's secret manager. The worker uses the same encryption secret to open the cloud profiles. Use an encrypted private connection to PostgreSQL and a persistent scratch disk sized for temporary copies of the encoded media. At the current bitrate, a three-hour capture is approximately 14 GB before temporary copies. Allow several copies per concurrent publish job.

```sh
docker build -t klaslane-api server/api
docker volume create klaslane-recording-work
docker run -d --name klaslane-recording-publisher --restart unless-stopped --no-healthcheck \
  --env-file /path/to/recording-worker.env \
  -e RECORDINGS_DIR=/recordings -v klaslane-recording-work:/recordings klaslane-api \
  python -m app.recording_publication
```

The API must have run its schema upgrade before the worker starts. The application server publishes local and cloud recordings by default. Set `RECORDING_PUBLICATION_LOCAL_ONLY=true` on the API to assign cloud publication to the separate worker. Supply the same `RECORDING_COMPRESSION_ENABLED` value to both publishers. If the separate worker is offline, completed cloud captures stay in private storage and show **Processing** until the worker resumes. A failed publish retains the captured files. Cloud segmented Egress supports jobs up to LiveKit's published limit. [Egress duration limits](https://docs.livekit.io/deploy/admin/quotas-and-limits/#egress-time-limits)

### Optimize finished MP4s

A recording shows **Processing** until the capture has been assembled. The original can then be played or downloaded while the worker optimizes it. Compose runs the worker by default. The worker encodes at a fixed quality setting and accepts a validated file when it saves at least 10%. Savings depend on the source. It checks duration, resolution, frame rate, audio metadata and frame-by-frame visual similarity. The original audio is copied. If the candidate misses the size or quality threshold, the original remains available as the only copy. Storage or scratch-space failures leave the recording in **Processing** while the worker retries.

The worker switches playback and downloads to the verified replacement, then removes the original. Failed original removal is retried. Existing recordings are eligible only if already queued. For versioned buckets, configure the bucket lifecycle to expire noncurrent versions if the operator wants deleted objects physically reclaimed.

The Compose worker starts with a 0.6-CPU limit. On the Klaslane server, `klaslane-recording-compressor-cpu.timer` checks for live sessions every five seconds and applies the limit to the running worker. It allows all host CPUs when no session is live and restores the 0.6-CPU limit during a session or when the database cannot confirm the host is idle. Set `RECORDING_COMPRESSION_IDLE_ONLY=true` on the worker to defer CPU work while classes are live. To compress only cloud recordings on a dedicated host, run `python -m app.recording_compression` from the matching API image with `RECORDING_COMPRESSION_CLOUD_ONLY=true` and the same PostgreSQL, JWT and scratch-disk settings. Local recordings require access to the API's recording volume.

## Preview or download a finished recording

Open the session history and use the built-in player to preview or seek. **Download** saves the same final MP4. For cloud recordings, Klaslane authorizes both requests and sends the browser to a signed URL for the private object. Preview links allow seeks within a four-hour window and download links are issued for five minutes. Reload the session to obtain a fresh preview URL.

## Create and manage a school

| Task | Where to do it |
| --- | --- |
| Create a school | Sign in as a platform admin. Open **Dashboard → Schools → Create a school**. Enter the school's name. Klaslane generates the optional sign-in code when you leave it blank. |
| Link an existing classroom | Select the school and use **Classrooms → Assign an existing classroom**. Existing classroom ownership and enrollment stay in place. Klaslane adds the teacher and approved students to the school roster where eligible. Platform admins can remove the classroom from a school if it needs to be reassigned. |
| Assign a school administrator | Open **Roster and school roles**. Enter the email of their existing Klaslane account, choose **School administrator**, and select **Add account**. You can also change the role for someone already in the roster. |
| Invite a new instructor | In the school workspace, open **Instructor authorization codes**, enter the instructor's email, and generate a code. Share it privately. The instructor selects **Instructor** at registration and uses that email and code. The code expires after 14 days and is consumed when registration adds the instructor to that school. |
| Add an instructor to another school | Open the destination school, then use **Roster and school roles → Add account** with the instructor's existing email. The same instructor can belong to multiple schools. |
| Find a school's administrators | Open **Roster and school roles** for the selected school. The roster shows each member's name, email, and school role. |
| Sign in as a school administrator | Use the person's existing Klaslane login, then open **Dashboard → Schools** and choose the school. |
| Import a roster | Upload a CSV with an `email` column. It links existing accounts and can enroll students in a selected classroom in that school. |
| Manage school settings | A school administrator can manage the school's roster and roles, configure Google Workspace or Microsoft Entra sign-in, set recording retention, and download the school audit CSV. Classroom ownership and platform-wide administration have their own permissions. |

The school sign-in code identifies the workspace during optional single sign-on. For Google Workspace or Microsoft Entra, configure the provider in the school's workspace and have roster members link their existing account before using the school sign-in option.

When creating a classroom, instructors choose a school they belong to. A platform administrator can use **Assign an existing classroom** to link older instructor classrooms before their next live session. Reissue any unused registration codes created before school-specific instructor authorization was introduced.
