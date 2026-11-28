import { Agent } from "@atproto/api";
import { RichText } from '@atproto/api'



/**
 * Represents a text content item in an MCP response.
 * This is the most basic type of content that can be returned.
 */
export interface TextContent {
  type: "text";
  text: string;
  [key: string]: unknown;
}

/**
 * Represents an image content item in an MCP response.
 * Contains the image data as a base64 string and its MIME type.
 */
export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
  [key: string]: unknown;
}

/**
 * Represents a resource content item in an MCP response.
 * Can contain either a text-based resource with URI or a blob-based resource.
 * Used for linking to external content or providing structured data.
 */
export interface ResourceContent {
  type: "resource";
  resource: {
    text: string;
    uri: string;
    mimeType?: string;
    [key: string]: unknown;
  } | {
    uri: string;
    blob: string;
    mimeType?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * Union type representing all possible content types that can be included in an MCP response.
 * Can be a text content, image content, or resource content.
 */
export type McpResponseContent = Array<TextContent | ImageContent | ResourceContent>;

/**
 * Represents a successful response from the MCP server.
 * Contains an array of content items that can be of any supported type.
 */
export interface McpSuccessResponse {
  content: McpResponseContent;
  [key: string]: unknown;
}

/**
 * Represents an error response from the MCP server.
 * Contains an error flag and an array of content items explaining the error.
 */
export interface McpErrorResponse {
  isError: true;
  content: McpResponseContent;
  [key: string]: unknown;
}

export function mcpLog(message: string): void {
  if (process.env.LOG_RESPONSES === 'true') {
    // See https://modelcontextprotocol.io/docs/tools/debugging - we should use the server.sendLoggingMessage method, but it is not working for some reason
    console.error(message);
  }
}

/**
 * Defense in depth against content-based tool-output rejection.
 *
 * Anthropic publishes a canary string whose sole purpose is to trip its
 * safety classifiers — `ANTHROPIC_MAGIC_STRING_TRIGGER_REFUSAL_` followed
 * by a hex digest. When a Bluesky user slips one into a bio, a post, a
 * profile description, etc., any tool that surfaces that text back
 * through Claude produces an empty/redacted tool_result client-side,
 * which appears to the user as a 60s "timed out" with no content.
 *
 * Since this server relays arbitrary user-generated content, one cheeky
 * follow is enough to break tools like `get-follows`, `get-profile`,
 * `get-timeline-posts`, etc. Scrub the literal pattern at the response
 * boundary so it can't reach the classifier. This is not a general
 * censorship hook — it targets exactly the published canary.
 */
const REFUSAL_CANARY_RE = /ANTHROPIC_MAGIC_STRING_TRIGGER_REFUSAL_[A-Za-z0-9]+/g;

export function redactRefusalCanary(text: string): string {
  return text.replace(REFUSAL_CANARY_RE, '[redacted: refusal-trigger canary]');
}

export function mcpErrorResponse(message: string): McpErrorResponse {
  const scrubbed = redactRefusalCanary(message);
  mcpLog(scrubbed);
  return {
    isError: true,
    content: [{
      type: "text",
      text: scrubbed
    }]
  };
}

export function mcpSuccessResponse(text: string): McpSuccessResponse {
  const scrubbed = redactRefusalCanary(text);
  mcpLog(scrubbed);
  return {
    content: [{
      type: "text",
      text: scrubbed
    }]
  };
}


/**
 * Helper function to get a human-readable name for built-in feeds
 */
export function getFeedNameFromId(id: string): string {
  const knownFeeds: Record<string, string> = {
    'home': 'Home Timeline',
    'following': 'Following',
    'what-hot': 'What\'s Hot',
    'discover': 'Discover',
    'for-you': 'For You'
  };
  
  return knownFeeds[id] || id;
}

/**
 * Cleans a handle or DID string
 * @param input A string that could be a DID or handle (potentially with @ prefix)
 * @returns The cleaned handle with @ removed or the original DID
 */
export function cleanHandle(input: string): string {
  if (!input) return '';
  
  // If it's a DID, return it as is
  if (input.startsWith('did:')) {
    return input;
  }
  
  // If it has a leading @, remove it
  if (input.startsWith('@')) {
    return input.substring(1);
  }
  
  // Otherwise return as is
  return input;
}


/**
 * Convert Bluesky post text + facets into Markdown
 * @param text The post text content
 * @param facets Optional array of facets from the post
 * @param options Optional formatting flags (e.g. xmlSafe to escape XML entities)
 * @returns Markdown formatted text with proper links and mentions
 */
export function facetsToMarkdown(
  text: string,
  facets?: any[],
  options?: { xmlSafe?: boolean }
): string {
  if (!text) return '';

  let markdown = '';
  try {
    const rt = new RichText({ text, facets: facets ?? [] });
    for (const segment of rt.segments()) {
      if (segment.isLink() && segment.link?.uri) {
        const uri = segment.link.uri;
        const strippedText = segment.text.replace(/^https?:\/\//i, '').replace(/\.{2,}$|…$/u, '');
        const strippedUri = uri.replace(/^https?:\/\//i, '');
        if (!segment.text || strippedUri.startsWith(strippedText)) {
          markdown += uri;
        } else {
          markdown += `[${segment.text}](${uri})`;
        }
      } else if (segment.isMention() && segment.mention?.did) {
        markdown += `[${segment.text}](https://bsky.app/profile/${segment.mention.did})`;
      } else if (segment.isTag() && segment.tag?.tag) {
        markdown += `#${segment.tag.tag}`;
      } else {
        markdown += segment.text;
      }
    }
  } catch {
    markdown = text;
  }

  return options?.xmlSafe ? escapeXml(markdown) : markdown;
}

/**
 * Formats any timestamp string/Date into a canonical ISO-8601 UTC string.
 * Falls back to the original string if parsing fails.
 */
export function formatIsoTimestamp(dateInput?: string | Date | null): string {
  if (!dateInput) return '';
  try {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(d.getTime())) {
      return typeof dateInput === 'string' ? dateInput : '';
    }
    return d.toISOString();
  } catch {
    return typeof dateInput === 'string' ? dateInput : '';
  }
}



/**
 * Format the summary text for the response
 */
export function formatSummaryText(postsCount: number, entityType: string = 'feed'): string {
  return `Retrieved ${postsCount} posts from the ${entityType}.`;
}


/**
 * Validate a feed or list URI by fetching its information
 * @param agent The ATP agent instance
 * @param uri The feed or list URI to validate
 * @param type The type of URI ('feed' or 'list')
 * @returns The feed/list information or null if invalid
 */
export async function validateUri(
  agent: Agent, 
  uri: string, 
  type: 'feed' | 'list'
): Promise<any | null> {
  try {
    let response;
    
    if (type === 'list' || uri.includes('app.bsky.graph.list')) {
      response = await agent.app.bsky.graph.getList({ list: uri });
    } else {
      response = await agent.app.bsky.feed.getFeedGenerator({ feed: uri });
    }
    
    if (!response.success) {
      return null;
    }
    
    return response.data;
  } catch (error) {
    return null;
  }
}

/**
 * Debugs the structure of a post to see where facets are stored
 * This is a temporary function to help with development
 */
export function debugPostStructure(post: any): void {
  console.error('DEBUG POST STRUCTURE:');
  console.error('Post has record:', !!post.record);
  
  if (post.record) {
    console.error('Record properties:', Object.keys(post.record));
    console.error('Has facets:', !!post.record.facets);
    
    if (post.record.facets) {
      console.error('First facet:', JSON.stringify(post.record.facets[0], null, 2));
    }
  }
  
  // Check if facets might be at another location
  console.error('Post properties:', Object.keys(post));
  console.error('Has facets at root:', !!post.facets);
  
  if (post.facets) {
    console.error('First facet at root:', JSON.stringify(post.facets[0], null, 2));
  }
}

/**
 * Helper function to escape XML special characters and strip control bytes
 * that are illegal in XML 1.0 (`0x00-0x08`, `0x0B`, `0x0C`, `0x0E-0x1F`, `0xFFFE`, `0xFFFF`).
 * @param unsafe The string to escape
 * @returns Well-formed XML-safe string
 */
export function escapeXml(unsafe: string): string {
  if (!unsafe) return '';
  // eslint-disable-next-line no-control-regex
  return unsafe
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Parse a Bluesky web URL and extract the handle and rkey
 * @param url The Bluesky web URL (e.g., https://bsky.app/profile/username.bsky.social/post/postid)
 * @returns An object containing the handle and rkey, or null if the URL is invalid
 */
export function parseBskyUrl(url: string): { handle: string, rkey: string } | null {
  try {
    // Remove any @ prefix if provided
    const cleanUrl = url.trim().replace(/^@/, '');
    
    // Match patterns like https://bsky.app/profile/username.bsky.social/post/postid
    const regex = /https?:\/\/bsky\.app\/profile\/([^\/]+)\/post\/([^\/\?#]+)/;
    const match = cleanUrl.match(regex);
    
    if (!match) return null;
    
    return {
      handle: match[1],
      rkey: match[2]
    };
  } catch (error) {
    return null;
  }
}

/**
 * Parse a Bluesky list web URL and extract the owner handle/DID and rkey.
 */
export function parseBskyListUrl(url: string): { handle: string; rkey: string } | null {
  try {
    const cleanUrl = url.trim().replace(/^@/, '');
    const regex = /https?:\/\/bsky\.app\/profile\/([^\/]+)\/lists\/([^\/\?#]+)/;
    const match = cleanUrl.match(regex);
    if (!match) return null;
    return {
      handle: match[1],
      rkey: match[2],
    };
  } catch {
    return null;
  }
}

const AT_POST_URI_RE = /^at:\/\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~-]+)$/;
const AT_LIST_URI_RE = /^at:\/\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.graph\.list\/([A-Za-z0-9._~-]+)$/;
const AT_LISTITEM_URI_RE = /^at:\/\/(did:[a-z0-9]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.graph\.listitem\/([A-Za-z0-9._~-]+)$/;

/**
 * Check whether a string is a valid AT URI for a Bluesky post (supports did:plc:, did:web:, etc.)
 */
export function isValidPostAtUri(uri: string): boolean {
  return AT_POST_URI_RE.test(uri.trim());
}

/**
 * Check whether a string is a valid AT URI for a Bluesky list (`app.bsky.graph.list`).
 */
export function isValidListAtUri(uri: string): boolean {
  return AT_LIST_URI_RE.test(uri.trim());
}

/**
 * Check whether a string is a valid AT URI for a Bluesky listitem (`app.bsky.graph.listitem`).
 */
export function isValidListItemAtUri(uri: string): boolean {
  return AT_LISTITEM_URI_RE.test(uri.trim());
}

async function resolveActorToDid(
  actorRaw: string,
  agent: Agent,
  handleCache?: Map<string, string>
): Promise<string | null> {
  const actor = cleanHandle(actorRaw);
  if (!actor) return null;
  if (actor.startsWith('did:')) {
    return /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/.test(actor) ? actor : null;
  }
  const cacheKey = actor.toLowerCase();
  if (handleCache?.has(cacheKey)) {
    return handleCache.get(cacheKey) ?? null;
  }
  if (typeof (agent as any).resolveHandle === 'function') {
    try {
      const resolveResponse = await agent.resolveHandle({ handle: actor });
      if (resolveResponse?.success && resolveResponse.data?.did) {
        handleCache?.set(cacheKey, resolveResponse.data.did);
        return resolveResponse.data.did;
      }
    } catch {
      // Fall through to getProfile if available
    }
  }
  if (typeof (agent as any).getProfile === 'function') {
    try {
      const profileRes = await agent.getProfile({ actor });
      if (profileRes?.success && profileRes.data?.did) {
        handleCache?.set(cacheKey, profileRes.data.did);
        return profileRes.data.did;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Convert a Bluesky post URL to an AT URI
 * @param url The Bluesky web URL (e.g., https://bsky.app/profile/username.bsky.social/post/postid)
 * @param agent The Agent instance to use for handle resolution
 * @param handleCache Optional handle -> DID cache for batch conversions
 * @returns The AT URI or null if conversion failed
 */
export async function convertBskyUrlToAtUri(
  url: string,
  agent: Agent,
  handleCache?: Map<string, string>
): Promise<string | null> {
  try {
    const parsed = parseBskyUrl(url);
    if (!parsed) return null;
    const did = await resolveActorToDid(parsed.handle, agent, handleCache);
    if (!did) return null;
    return `at://${did}/app.bsky.feed.post/${parsed.rkey}`;
  } catch {
    return null;
  }
}

/**
 * Normalize either an AT list URI or a Bluesky `/lists/` web URL into an AT list URI.
 */
export async function normalizeListUri(
  input: string,
  agent: Agent,
  handleCache?: Map<string, string>
): Promise<string | null> {
  if (!input) return null;
  const trimmed = input.trim().replace(/^@/, '');
  if (isValidListAtUri(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const parsed = parseBskyListUrl(trimmed);
    if (!parsed) return null;
    const did = await resolveActorToDid(parsed.handle, agent, handleCache);
    if (!did) return null;
    return `at://${did}/app.bsky.graph.list/${parsed.rkey}`;
  }
  return null;
}

/**
 * Normalize either an AT post URI (did:plc / did:web) or a Bluesky web URL into an AT post URI.
 */
export async function normalizePostUri(
  input: string,
  agent: Agent,
  handleCache?: Map<string, string>
): Promise<string | null> {
  if (!input) return null;
  const trimmed = input.trim().replace(/^@/, '');
  if (isValidPostAtUri(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return await convertBskyUrlToAtUri(trimmed, agent, handleCache);
  }
  return null;
}

const pdsEndpointCache = new Map<string, { endpoint: string; expiresAt: number }>();
const PDS_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Resolve the ATProto PDS base URL (e.g. https://inkcap.us-east.host.bsky.network)
 * from a user's DID document (`did:plc:` via plc.directory or `did:web:` via .well-known/did.json).
 */
export async function resolvePdsEndpoint(did: string): Promise<string | null> {
  const cached = pdsEndpointCache.get(did);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.endpoint;
  }

  let didDocUrl: string;
  if (did.startsWith('did:plc:')) {
    didDocUrl = `https://plc.directory/${encodeURIComponent(did)}`;
  } else if (did.startsWith('did:web:')) {
    const rawDomain = did.slice('did:web:'.length);
    const parts = rawDomain.split(':').map(decodeURIComponent);
    if (parts.length === 1) {
      didDocUrl = `https://${parts[0]}/.well-known/did.json`;
    } else {
      didDocUrl = `https://${parts[0]}/${parts.slice(1).join('/')}/did.json`;
    }
  } else {
    return null;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(didDocUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const doc = (await res.json()) as {
        service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }>;
      };
      const svc = doc.service?.find(
        (s) =>
          s.id === '#atproto_pds' ||
          (typeof s.id === 'string' && s.id.endsWith('#atproto_pds')) ||
          s.type === 'AtprotoPersonalDataServer'
      );
      if (!svc?.serviceEndpoint || typeof svc.serviceEndpoint !== 'string') {
        return null;
      }
      const endpoint = svc.serviceEndpoint.replace(/\/+$/, '');
      pdsEndpointCache.set(did, { endpoint, expiresAt: Date.now() + PDS_CACHE_TTL_MS });
      return endpoint;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Extract the first URL from text
 * Returns null if no URL found
 */
export function extractFirstUrl(text: string): string | null {
  // URL regex that handles common patterns
  const urlRegex = /https?:\/\/[^\s<>"{}|\\^`\[\]]+/gi;
  const match = text.match(urlRegex);
  return match ? match[0] : null;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

/**
 * Parse EXIF orientation (1..8) from a JPEG APP1 segment payload (starting after segment length).
 */
function parseJpegExifOrientation(segData: Buffer): number | null {
  // Must begin with "Exif\0\0" followed by at least an 8-byte TIFF header
  if (segData.length < 14) return null;
  if (
    segData[0] !== 0x45 ||
    segData[1] !== 0x78 ||
    segData[2] !== 0x69 ||
    segData[3] !== 0x66 ||
    segData[4] !== 0x00 ||
    segData[5] !== 0x00
  ) {
    return null;
  }

  const tiffStart = 6;
  const isLittleEndian = segData[tiffStart] === 0x49 && segData[tiffStart + 1] === 0x49;
  const isBigEndian = segData[tiffStart] === 0x4d && segData[tiffStart + 1] === 0x4d;
  if (!isLittleEndian && !isBigEndian) return null;

  const readU16 = (pos: number) =>
    isLittleEndian ? segData.readUInt16LE(pos) : segData.readUInt16BE(pos);
  const readU32 = (pos: number) =>
    isLittleEndian ? segData.readUInt32LE(pos) : segData.readUInt32BE(pos);

  if (readU16(tiffStart + 2) !== 42) return null;
  const ifd0Rel = readU32(tiffStart + 4);
  const ifd0 = tiffStart + ifd0Rel;
  if (ifd0 < tiffStart || ifd0 + 2 > segData.length) return null;

  const entryCount = readU16(ifd0);
  for (let i = 0; i < entryCount; i++) {
    const entryPos = ifd0 + 2 + i * 12;
    if (entryPos + 12 > segData.length) break;
    const tag = readU16(entryPos);
    if (tag === 0x0112) {
      const fieldType = readU16(entryPos + 2);
      const count = readU32(entryPos + 4);
      if (fieldType === 3 && count === 1) {
        const orientation = readU16(entryPos + 8);
        if (orientation >= 1 && orientation <= 8) {
          return orientation;
        }
      }
      return null;
    }
  }
  return null;
}

/**
 * Parse pixel dimensions (width, height) from raw PNG, JPEG (including EXIF orientation),
 * GIF, or WebP (VP8 / VP8L / VP8X) bytes without external dependencies.
 * Returns null if the format is unrecognized or truncated/malformed.
 */
export function parseImageDimensions(bytes: Uint8Array | Buffer): ImageDimensions | null {
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (buf.length < 10) return null;

  // 1. PNG: 8-byte signature + IHDR chunk
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a &&
    buf.toString('ascii', 12, 16) === 'IHDR'
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // 2. GIF: GIF87a or GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    const sig = buf.toString('ascii', 0, 6);
    if (sig === 'GIF87a' || sig === 'GIF89a') {
      const width = buf.readUInt16LE(6);
      const height = buf.readUInt16LE(8);
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // 3. WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (
    buf.length >= 16 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunkType = buf.toString('ascii', 12, 16);
    if (chunkType === 'VP8 ' && buf.length >= 30) {
      // Lossy VP8 bitstream keyframe start code 0x9D 0x01 0x2A at bytes 23..25
      if (
        (buf[20] & 0x01) === 0 &&
        buf[23] === 0x9d &&
        buf[24] === 0x01 &&
        buf[25] === 0x2a
      ) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      return null;
    }
    if (chunkType === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunkType === 'VP8X' && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
  }

  // 4. JPEG: 0xFF 0xD8 + marker walk (EXIF orientation + SOF in any order before SOS)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    let orientation = 1;
    let rawWidth = 0;
    let rawHeight = 0;
    while (offset < buf.length) {
      if (buf[offset] !== 0xff) {
        break;
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;

      // Standalone markers without payload length
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        continue;
      }
      // EOI (0xD9) or SOS (0xDA) — stop before entropy-coded image stream
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;

      if (marker === 0xe1 && segLen >= 16) {
        const parsedOri = parseJpegExifOrientation(buf.subarray(offset + 2, offset + segLen));
        if (parsedOri !== null) {
          orientation = parsedOri;
        }
      }

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7 && rawWidth === 0 && rawHeight === 0) {
        rawHeight = buf.readUInt16BE(offset + 3);
        rawWidth = buf.readUInt16BE(offset + 5);
      }

      offset += segLen;
    }
    if (rawWidth > 0 && rawHeight > 0) {
      const swapped = orientation >= 5 && orientation <= 8;
      return swapped ? { width: rawHeight, height: rawWidth } : { width: rawWidth, height: rawHeight };
    }
    return null;
  }

  return null;
}

/**
 * Sniff raster image MIME type from magic bytes when recognizable, falling back to extension.
 */
export function detectImageMimeType(filePath: string, bytes?: Uint8Array | Buffer): string {
  if (bytes && bytes.length >= 12) {
    const buf = Buffer.isBuffer(bytes)
      ? bytes
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return 'image/png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    const gifSig = buf.toString('ascii', 0, 6);
    if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
      return 'image/gif';
    }
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      return 'image/webp';
    }
  }

  const lower = filePath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}
