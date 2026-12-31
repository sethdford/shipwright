/** The questions a reviewer answers about a change, each by itself: one score for all hides which one failed. */
export const CRITERIA = [
  {
    id: "asked",
    asks: "It does everything the issue asks for, and in the way the issue asks for it.",
  },
  {
    id: "edges",
    asks: "It is right for empty, extreme, repeated and unusual inputs that the issue implies.",
  },
  {
    id: "safe",
    asks: "Whatever worked before and is not named in the issue still works the same.",
  },
  {
    id: "proven",
    asks: "Its tests would fail without the change and check what the issue is about.",
  },
] as const;
