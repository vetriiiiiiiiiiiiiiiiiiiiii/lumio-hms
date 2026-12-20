/** Synthetic phone audio for tests. */
export const tone = (ms: number, amp = 8000) => {
  const n = ms * 8, b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / 8000)), i * 2);
  return b;
};
export const silence = (ms: number) => Buffer.alloc(ms * 16);
