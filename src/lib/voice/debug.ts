function field(value: unknown, key: string): unknown {
  if (typeof value === "object" && value !== null)
    return Reflect.get(value, key);
}

export function logVoiceDebug(event: unknown, interviewerPlaying: boolean) {
  const type = field(event, "type");
  switch (type) {
    case "session.created":
    case "session.updated": {
      const audio = field(field(event, "session"), "audio");
      console.log(`[voice-debug] ${type}`, {
        turn_detection: field(field(audio, "input"), "turn_detection"),
      });
      break;
    }
    case "input_audio_buffer.speech_started":
    case "input_audio_buffer.speech_stopped":
      console.log(`[voice-debug] ${type}`, {
        timestamp: new Date().toISOString(),
        interviewerPlaying,
      });
      break;
    case "output_audio_buffer.cleared":
    case "output_audio_buffer.stopped": {
      const responseId = field(event, "response_id");
      console.log(`[voice-debug] ${type}`, {
        response_id: typeof responseId === "string" ? responseId : undefined,
      });
      break;
    }
    case "response.done": {
      const response = field(event, "response");
      const status = field(response, "status");
      const details = field(response, "status_details");
      const reason = field(details, "reason");
      console.log("[voice-debug] response.done", {
        status: typeof status === "string" ? status : undefined,
        status_details:
          typeof reason === "string"
            ? { reason }
            : details === null
              ? null
              : undefined,
      });
      break;
    }
  }
}
