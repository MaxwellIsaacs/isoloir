import type { Progress, Report } from '@sealed/protocol/bundle';

export type RecountRequest = { type: 'start'; bundle: unknown; expectedServerPk?: string };

export type RecountResponse =
  | { type: 'progress'; progress: Progress }
  | { type: 'done'; report: Report }
  | { type: 'error'; message: string };
