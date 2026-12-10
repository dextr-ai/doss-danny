/* global jest, NodeJS */
import { format } from 'util';
import logger from '../../utils/logger';

const CONSOLE_METHODS = [
  'log',
  'info',
  'warn',
  'error',
  'debug',
  'trace',
] as const;

// Every sink a log line can reach: winston's Console transport writes to console._stdout,
// and any other logger or stray console call ends up in console.* or process.stdout/stderr.
export function captureEverythingLogged() {
  const lines: string[] = [];
  const consoleStreams = console as unknown as Record<
    '_stdout' | '_stderr',
    NodeJS.WritableStream | undefined
  >;
  const streams = new Set(
    [
      process.stdout,
      process.stderr,
      consoleStreams._stdout,
      consoleStreams._stderr,
    ].filter((stream): stream is NodeJS.WritableStream => Boolean(stream)),
  );
  const spies = [
    ...CONSOLE_METHODS.map((method) =>
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(format(...args));
      }),
    ),
    ...[...streams].map((stream) =>
      jest.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        lines.push(String(chunk));
        return true;
      }),
    ),
  ];
  const level = logger.level;
  logger.level = 'silly';
  return {
    lines,
    restore: () => {
      logger.level = level;
      spies.forEach((spy) => spy.mockRestore());
    },
  };
}
