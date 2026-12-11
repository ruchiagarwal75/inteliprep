function field(value: unknown, key: string): unknown {
  if (typeof value === "object" && value !== null)
    return Reflect.get(value, key);
}

export function realtimeTurnDetection(event: unknown): unknown {
  const audio = field(field(event, "session"), "audio");
  return field(field(audio, "input"), "turn_detection");
}

function logLine(type: string, details: string) {
  const now = new Date();
  const time = `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, "0")}`;
  console.log(`[voice-debug] ${time} ${type}${details}`);
}

function textField(key: string, value: unknown) {
  return typeof value === "string" && /^[\w.-]+$/u.test(value)
    ? ` ${key}=${value}`
    : "";
}

export function logVoiceDebug(event: unknown, interviewerPlaying: boolean) {
  const type = field(event, "type");
  switch (type) {
    case "session.created":
    case "session.updated": {
      const turnDetection = realtimeTurnDetection(event);
      logLine(type, ` turn_detection=${JSON.stringify(turnDetection)}`);
      break;
    }
    case "input_audio_buffer.speech_started":
    case "input_audio_buffer.speech_stopped":
      logLine(type, ` interviewerPlaying=${interviewerPlaying}`);
      break;
    case "response.created":
      logLine(
        type,
        textField("response_id", field(field(event, "response"), "id")),
      );
      break;
    case "output_audio_buffer.started":
    case "output_audio_buffer.cleared":
    case "output_audio_buffer.stopped":
      logLine(type, textField("response_id", field(event, "response_id")));
      break;
    case "response.done": {
      const response = field(event, "response");
      const status = field(response, "status");
      const reason = field(field(response, "status_details"), "reason");
      logLine(type, textField("status", status) + textField("reason", reason));
      break;
    }
  }
}
