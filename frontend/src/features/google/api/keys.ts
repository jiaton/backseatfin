/** Query keys for the Google feature (one place, so mutations invalidate the right ones). */
export const googleKeys = {
  all: ['google'] as const,
  /** This profile's account (Settings). */
  status: ['google', 'status'] as const,
  /** Every profile's account (the owner's Members). */
  accounts: ['google', 'accounts'] as const,
}
