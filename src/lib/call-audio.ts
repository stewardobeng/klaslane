// Older DOM and LiveKit types only describe the boolean form. Requesting the
// all-playback mode as an ideal lets browsers fall back to regular echo cancellation.
const echoCancellation = { ideal: "all" } as unknown as ConstrainBoolean;

export const microphoneCapture = {
  echoCancellation,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};
