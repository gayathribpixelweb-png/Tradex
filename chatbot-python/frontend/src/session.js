export function createSessionId() {
  return crypto.randomUUID();
}

export function rotateSessionId(sessionRef) {
  sessionRef.current = createSessionId();
  return sessionRef.current;
}
