"use server";

import { clientDecision } from "@/app/db/serviceDeskPublic";

/** The client's answer from the emailed link. The token is the only key. */
export async function submitClientDecision(token, input) {
  try {
    return await clientDecision(String(token), {
      approve: Boolean(input?.approve),
      name: String(input?.name ?? ""),
      comment: String(input?.comment ?? "").slice(0, 2000),
      rating: input?.rating ? Number(input.rating) : null,
    });
  } catch (err) {
    console.error("[service-confirm]", err);
    return { success: false, error: "Something went wrong. Please try again, or reply to our email." };
  }
}
