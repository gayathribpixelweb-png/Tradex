import test from "node:test";
import assert from "node:assert/strict";
import { createSessionId, rotateSessionId } from "./session.js";

test("clear-chat session rotation creates an isolated session id", () => {
  const sessionRef = { current: createSessionId() };
  const previous = sessionRef.current;

  const next = rotateSessionId(sessionRef);

  assert.notEqual(next, previous);
  assert.equal(sessionRef.current, next);
});
