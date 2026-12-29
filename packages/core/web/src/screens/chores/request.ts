// Requests the shared api.ts wrapper cannot make: api.del sends no body, but the untick route reads {date, profile_id}.
import { ApiError } from '../../api.ts';
import { writeFetch } from '../../net.ts';

/** The `error` code the Worker returns for a failed request, or 'error' when there is none. */
export async function errorCode(res: Response): Promise<string> {
  try {
    return ((await res.json()) as { error?: string }).error ?? 'error';
  } catch {
    return 'error';
  }
}

/** The error code of a failed call (`network` for a dropped connection). */
export const codeOf = (err: unknown): string => (err instanceof ApiError ? err.code : 'error');

export async function deleteJson(path: string, body: unknown): Promise<void> {
  let res: Response;
  try {
    res = await writeFetch(path, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Network error');
  }
  if (res.status === 401) {
    location.href = '/signin';
    throw new ApiError(401, 'unauthorized');
  }
  if (!res.ok) throw new ApiError(res.status, await errorCode(res));
}
