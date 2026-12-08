export const VOICE_BROWSER_MESSAGE =
  "Voice needs desktop Chrome, Edge or Safari.";
export function supportedVoiceBrowser(ua: string, touchPoints = 0) {
  if (
    /Android|iPhone|iPad|iPod|Mobile|OPR\//iu.test(ua) ||
    (/Macintosh/iu.test(ua) && touchPoints > 1)
  )
    return false;
  return /(?:Chrome|Edg)\//u.test(ua) || /Version\/[\d.]+.*Safari\//u.test(ua);
}
export function voiceBrowserReady() {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    supportedVoiceBrowser(navigator.userAgent, navigator.maxTouchPoints) &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof RTCPeerConnection !== "undefined"
  );
}

export type VoiceDevices = Awaited<ReturnType<typeof checkVoiceDevices>>;
/** No provider request, account mutation or credit operation happens here. */
export async function checkVoiceDevices() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  let peer: RTCPeerConnection | undefined, context: AudioContext | undefined;
  try {
    peer = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    context.createMediaStreamSource(stream).connect(analyser);
    const speaker = new Audio();
    speaker.autoplay = true;
    const channel = peer.createDataChannel("oai-events");
    for (const track of stream.getTracks()) peer.addTrack(track, stream);
    const connection = peer;
    await new Promise<void>((resolve, reject) => {
      let gathered = false;
      const timeout = setTimeout(
        () =>
          finish(
            Error(
              "WebRTC could not gather a public network candidate. Check your VPN or firewall and try again.",
            ),
          ),
        12000,
      );
      function finish(error?: Error) {
        clearTimeout(timeout);
        connection.removeEventListener("icecandidate", candidate);
        connection.removeEventListener("icegatheringstatechange", state);
        if (error) reject(error);
        else resolve();
      }
      function candidate(event: RTCPeerConnectionIceEvent) {
        if (
          event.candidate &&
          /\styp\s(?:srflx|relay)\b/u.test(event.candidate.candidate)
        )
          gathered = true;
      }
      function state() {
        if (connection.iceGatheringState === "complete")
          finish(
            gathered
              ? undefined
              : Error(
                  "WebRTC could not reach the public STUN server. Check your VPN or firewall and try again.",
                ),
          );
      }
      connection.addEventListener("icecandidate", candidate);
      connection.addEventListener("icegatheringstatechange", state);
      void connection
        .createOffer()
        .then((offer) => connection.setLocalDescription(offer))
        .catch(() =>
          finish(
            Error(
              "WebRTC could not create a connection. Try another supported browser.",
            ),
          ),
        );
    });
    const audioContext = context;
    return {
      stream,
      peer,
      channel,
      context,
      analyser,
      speaker,
      async playTestSound() {
        await audioContext.resume();
        const oscillator = audioContext.createOscillator(),
          gain = audioContext.createGain(),
          output = audioContext.createMediaStreamDestination();
        gain.gain.value = 0.08;
        oscillator.connect(gain).connect(output);
        speaker.srcObject = output.stream;
        oscillator.start();
        await speaker.play();
        setTimeout(() => {
          oscillator.stop();
          for (const track of output.stream.getTracks()) track.stop();
        }, 400);
      },
      close() {
        speaker.pause();
        speaker.srcObject = null;
        for (const track of stream.getTracks()) track.stop();
        connection.close();
        void audioContext.close();
      },
    };
  } catch (cause) {
    for (const track of stream.getTracks()) track.stop();
    peer?.close();
    await context?.close();
    throw cause;
  }
}
export function micLevel(analyser: AnalyserNode) {
  const data = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(data);
  return Math.min(
    1,
    Math.sqrt(
      data.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) /
        data.length,
    ) * 4,
  );
}
