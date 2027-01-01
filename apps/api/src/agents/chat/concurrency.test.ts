import { describe, expect, it } from "vitest";
import { CHAT_MESSAGE_CONCURRENCY } from "./concurrency";

describe("chat message concurrency", () => {
  it("応答中の後続 submit を drop で拒否する設定になっている", () => {
    expect(CHAT_MESSAGE_CONCURRENCY).toBe("drop");
  });
});
