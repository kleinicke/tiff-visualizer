/** Directory bytes are read, and kept, in blocks of this size. */
export const HEADER_BLOCK = 16 * 1024;
// A large index or OME description often spans hundreds of adjacent
// blocks. Keep cache granularity small for individual viewport lookups.
export const MAX_HEADER_READ = 256 * 1024;
export const CACHE_BYTES = 16 * 1024 * 1024;
