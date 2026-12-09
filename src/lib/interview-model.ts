export function isModernInterviewModel(
  model: string | null | undefined,
): boolean {
  return /^gpt-6\.[12]-(?:sol|terra)(?:-|$)/u.test(model ?? "");
}
