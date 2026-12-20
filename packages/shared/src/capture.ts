import { z } from 'zod';

const text = (max: number) =>
  z.union([z.string(), z.number().transform(String)]).transform((s) => s.trim().slice(0, max));

/**
 * What a source may send. Only these fields are kept; everything else is dropped before it is stored.
 * Meta Lead Ads, the website form and the rest all post this same small JSON (a relay maps their own formats).
 */
export const capturePayload = z.object({
  name: text(200).optional(),
  phone: text(40).optional(),
  email: text(200).optional(),
  course: text(120).optional(),
  language: text(40).optional(),
  message: text(2000).optional(),
});
export type CapturePayload = z.infer<typeof capturePayload>;

export type CaptureResult = 'created' | 'duplicate' | 'invalid' | 'refused';
