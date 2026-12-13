import type * as NodeFs from 'node:fs';

type FileSystem = Pick<typeof NodeFs, 'readFileSync' | 'writeFileSync'>;

/** One small text file the app keeps in its data folder. */
export interface StateFile {
  /** The stored text, or undefined when there is none or it cannot be read. */
  read(): string | undefined;
  /** Best effort: a failed write is reported and the app carries on. Says whether the text was saved. */
  write(text: string): boolean;
}

export function createStateFile(fs: FileSystem, path: string, log: Pick<Console, 'error'>): StateFile {
  return {
    read() {
      try {
        return fs.readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    write(text) {
      try {
        fs.writeFileSync(path, text, 'utf8');
        return true;
      } catch (error) {
        log.error('Unable to save Deski state:', error);
        return false;
      }
    },
  };
}
