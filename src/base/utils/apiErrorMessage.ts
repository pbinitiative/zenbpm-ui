import axios from 'axios';

/**
 * The first line the engine puts in front of the reason when a request passed
 * on to the leader of a partition fails, e.g. `client call to fail job 42
 * failed`. It names the transport, not what the operator has to change.
 */
const TRANSPORT_PREFIX = /^client call to [^\n]* failed\n/;

/**
 * The message of a refused API request. The engine names the exact limit or
 * state in it (for example `jobs.maxRetries`), which a generic text would hide.
 * The line naming the transport is left out.
 */
export function apiErrorMessage(error: unknown): string | undefined {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { message?: unknown } | undefined;
    if (typeof data?.message === 'string') {
      const message = data.message.replace(TRANSPORT_PREFIX, '');
      if (message !== '') return message;
    }
  }
  if (error instanceof Error && error.message !== '') return error.message;
  return undefined;
}
