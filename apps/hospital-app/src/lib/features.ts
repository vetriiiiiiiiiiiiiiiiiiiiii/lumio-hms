/**
 * Features hidden from staff for now. The server side stays in place and tested; flipping a switch
 * back to true shows the screens again.
 *
 * voiceReceptionist: the AI phone receptionist (calls, AI bookings, reminder calls, AI analytics).
 * Hidden by the owner's decision on 2026-12-21; it also needs telephony and speech accounts to work.
 */
export const FEATURES = { voiceReceptionist: false } as const;
