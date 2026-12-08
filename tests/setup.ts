import { beforeEach, vi } from "vitest";
// Ordinary checks must never contact a live OpenAI endpoint, even with a fixture key.
const testFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (new URL(url, "http://localhost").hostname === "api.openai.com")
    throw Error(
      "Live OpenAI requests are blocked in tests. Stub the provider transport.",
    );
  return testFetch(input, init);
};
import {
  requireCandidateIdentity,
  candidateSession,
} from "@/lib/candidate-auth";

// Transactional email is a boundary, just like Auth. Dedicated outbox tests
// unmock it and use isolated Postgres plus a stubbed sender.
vi.mock("@/lib/account-onboarding", () => ({ observeAccountAccess: vi.fn() }));
const testCandidate = "11111111-1111-4111-8111-111111111111";
// Legacy engine tests use an entitled fixture. Access policy tests unmock this
// adapter and run the real SQL policy against isolated Postgres.
vi.mock("@/lib/mock-start-access", async (original) => ({
  ...(await original<typeof import("@/lib/mock-start-access")>()),
  withMockStartAccess: async <T>(
    _input: unknown,
    create: (existingSessionId?: string) => Promise<T>,
  ) => create(),
}));
vi.mock("@/lib/candidate-auth", async (original) => ({
  ...(await original<typeof import("@/lib/candidate-auth")>()),
  requireCandidateIdentity: vi.fn(
    async () => "11111111-1111-4111-8111-111111111111",
  ),
  candidateSession: vi.fn(async () => ({
    id: "11111111-1111-4111-8111-111111111111",
    kind: "account" as const,
  })),
}));
vi.mock("@/lib/candidate-context", async (original) => {
  const actual = await original<typeof import("@/lib/candidate-context")>();
  return {
    ...actual,
    currentCandidateId: () =>
      actual.currentCandidateId() ?? "11111111-1111-4111-8111-111111111111",
  };
});
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_test_fixture";
process.env.INTELIPREP_ALLOW_TEST_INTERVIEWS = "1";
process.env.INTERVIEW_RESUME_SECRET =
  "test-only-stable-dedicated-resume-secret";

// Each test starts with fresh local quotas; individual tests can exercise exhaustion.
beforeEach(() => {
  if (vi.isMockFunction(requireCandidateIdentity)) {
    vi.mocked(requireCandidateIdentity).mockResolvedValue(testCandidate);
  }
  if (vi.isMockFunction(candidateSession)) {
    vi.mocked(candidateSession).mockImplementation(async () => ({
      id: await requireCandidateIdentity(),
      kind: "account",
    }));
  }
  const state = globalThis as typeof globalThis & {
    inteliprepRequestCounters?: Map<string, unknown>;
  };
  state.inteliprepRequestCounters?.clear();
});
