import { expect, it } from "vitest";
import { isModernInterviewModel } from "@/lib/interview-model";

it.each([
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-6.2-terra",
  "gpt-6.2-sol-2026-12-01",
])("recognizes %s as a modern interview model", (model) => {
  expect(isModernInterviewModel(model)).toBe(true);
});

it.each([
  "gpt-4o",
  "gpt-6-sol",
  "gpt-6.2-luna",
  "gpt-6.2-solarium",
  "gpt-6.3-sol",
  "",
  null,
  undefined,
])("keeps %s on the legacy path", (model) => {
  expect(isModernInterviewModel(model)).toBe(false);
});
