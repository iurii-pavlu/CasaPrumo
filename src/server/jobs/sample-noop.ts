import type { JobDefinition } from "./types";

/**
 * B-07 sample: does nothing, once an hour. It proves that the worker, the America/Sao_Paulo
 * schedule and the `job_runs` log work end to end; real jobs (BACKEND §5) come with their tasks.
 */
export const sampleNoop: JobDefinition = {
  name: "sample_noop",
  description: "Sample job: does nothing, logs a run every hour",
  schedule: "0 * * * *",
  async run() {},
};
