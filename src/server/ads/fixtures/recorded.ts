import type { AdsRequest, AdsResponse, AdsTransport } from "../transport";

/** Answers in order, and keeps what was asked. */
export function recorded(...answers: AdsResponse[]): { transport: AdsTransport; asked: AdsRequest[] } {
  const asked: AdsRequest[] = [];
  return {
    asked,
    transport: async (request) => {
      asked.push(request);
      const answer = answers[asked.length - 1];
      if (!answer) throw new Error("asked for more pages than were recorded");
      return answer;
    },
  };
}
