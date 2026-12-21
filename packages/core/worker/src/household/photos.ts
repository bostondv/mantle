// The household's object store: the R2Bucket the app code uses as `PHOTOS`. The one bucket is shared by every household, so
// each key is stored under `h/<household id>/`. Keys are prefixed on every call and the prefix is stripped from every
// result, so a household can only see its own objects. A key with a `..` segment or an absolute path is refused.

const prefixOf = (householdId: string) => `h/${householdId}/`;

function checkedKey(key: string): string {
  if (!key || key.startsWith('/') || key.includes('\\') || key.split('/').includes('..')) throw new TypeError('invalid object key');
  return key;
}

/** Wraps an R2 object so its `key` is the household's own key. Every other member is passed through. */
function unprefixed<T extends object>(obj: T, prefix: string): T {
  return new Proxy(obj, {
    get(target, prop) {
      if (prop === 'key') return (target as { key: string }).key.slice(prefix.length);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * The R2Bucket surface the app uses (get, head, put, delete, list), over the shared bucket for one household. Cast once.
 * Multipart uploads are not offered: nothing in the app uses them.
 */
export function scopedBucket(bucket: R2Bucket, householdId: string): R2Bucket {
  const prefix = prefixOf(householdId);
  const scoped = {
    async get(key: string, options?: R2GetOptions) {
      const obj = await bucket.get(prefix + checkedKey(key), options);
      return obj ? unprefixed(obj, prefix) : null;
    },
    async head(key: string) {
      const obj = await bucket.head(prefix + checkedKey(key));
      return obj ? unprefixed(obj, prefix) : null;
    },
    async put(key: string, value: unknown, options?: R2PutOptions) {
      const obj = await bucket.put(prefix + checkedKey(key), value as ReadableStream, options);
      return unprefixed(obj, prefix);
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys.map((k) => prefix + checkedKey(k)) : prefix + checkedKey(keys);
      await bucket.delete(list);
    },
    async list(options?: R2ListOptions) {
      if (options?.prefix) checkedKey(options.prefix);
      const page = await bucket.list({ ...options, prefix: prefix + (options?.prefix ?? '') });
      return {
        ...page,
        objects: page.objects.map((o) => unprefixed(o, prefix)),
        delimitedPrefixes: page.delimitedPrefixes.map((p) => p.slice(prefix.length)),
      };
    },
  };
  return scoped as unknown as R2Bucket;
}

/** The prefix the bucket holds a household's objects under (for deleting them all, see household/do.ts). */
export const householdPrefix = prefixOf;
