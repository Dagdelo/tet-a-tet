// SPDX-License-Identifier: AGPL-3.0-or-later

// The content digest of a nupkg (tetatet/docs/updater.md section 4.2). Velopack's delta rebuild gives the
// same entries as the vpk-packed full package in a different zip container, so the rebuilt file cannot
// match the signed byte sha256. This digest covers only entry names and uncompressed contents:
//
//   sha256 over "<name>\t<sha256 hex of the entry's contents>\n" for each non-directory entry, with the
//   name as its raw UTF-8 bytes from the zip, sorted by those bytes.
//
// It reads the central directory and streams each entry, so a 264 MB package never sits in memory.

import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {crc32, createInflateRaw} from 'node:zlib';

export class InvalidNupkgError extends Error {
	public constructor(message: string) {
		super(message);
		this.name = 'InvalidNupkgError';
	}
}

interface ZipEntry {
	readonly nameBytes: Buffer;
	readonly name: string;
	readonly method: number;
	readonly crc: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_EXTRA_ID = 0x0001;
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8 = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const METHOD_AES = 99;
// ignoreBOM keeps a leading U+FEFF in a name instead of dropping it.
const UTF8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function isZlibError(error: unknown): boolean {
	const code = error != null && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
	return typeof code === 'string' && code.startsWith('Z_');
}

function fail(message: string): never {
	throw new InvalidNupkgError(message);
}

function toSafeNumber(value: bigint, what: string): number {
	if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail(`${what} is too large`);
	return Number(value);
}

async function readAt(handle: Awaited<ReturnType<typeof open>>, position: number, length: number): Promise<Buffer> {
	const buffer = Buffer.alloc(length);
	const {bytesRead} = await handle.read(buffer, 0, length, position);
	if (bytesRead !== length) fail(`short read at ${position}`);
	return buffer;
}

interface CentralDirectory {
	readonly offset: number;
	readonly size: number;
	readonly entries: number;
}

async function findCentralDirectory(
	handle: Awaited<ReturnType<typeof open>>,
	fileSize: number,
): Promise<CentralDirectory> {
	if (fileSize < EOCD_SIZE) fail('too small to be a zip');
	const tailLength = Math.min(fileSize, EOCD_SIZE + 0xffff);
	const tailStart = fileSize - tailLength;
	const tail = await readAt(handle, tailStart, tailLength);
	let eocd = -1;
	for (let index = tailLength - EOCD_SIZE; index >= 0; index -= 1) {
		if (
			tail.readUInt32LE(index) === EOCD_SIGNATURE &&
			index + EOCD_SIZE + tail.readUInt16LE(index + 20) === tailLength
		) {
			eocd = index;
			break;
		}
	}
	if (eocd < 0) fail('no end of central directory record');
	if (tail.readUInt16LE(eocd + 4) !== 0 || tail.readUInt16LE(eocd + 6) !== 0) fail('multi-disk zips are not supported');
	let entries = tail.readUInt16LE(eocd + 10);
	let size = tail.readUInt32LE(eocd + 12);
	let offset = tail.readUInt32LE(eocd + 16);
	const eocdPosition = tailStart + eocd;
	if (eocdPosition >= ZIP64_LOCATOR_SIZE) {
		const locator = await readAt(handle, eocdPosition - ZIP64_LOCATOR_SIZE, ZIP64_LOCATOR_SIZE);
		if (locator.readUInt32LE(0) === ZIP64_LOCATOR_SIGNATURE) {
			const recordOffset = toSafeNumber(locator.readBigUInt64LE(8), 'zip64 record offset');
			if (recordOffset + 56 > eocdPosition - ZIP64_LOCATOR_SIZE) fail('zip64 end of central directory is out of range');
			const record = await readAt(handle, recordOffset, 56);
			if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) fail('bad zip64 end of central directory');
			entries = toSafeNumber(record.readBigUInt64LE(32), 'entry count');
			size = toSafeNumber(record.readBigUInt64LE(40), 'central directory size');
			offset = toSafeNumber(record.readBigUInt64LE(48), 'central directory offset');
		}
	}
	if (offset + size > fileSize) fail('central directory is out of range');
	if (size > MAX_CENTRAL_DIRECTORY_BYTES) fail('central directory is too large');
	return {offset, size, entries};
}

function decodeName(bytes: Buffer, flags: number): string {
	const ascii = bytes.every((byte) => byte < 0x80);
	if (!ascii && (flags & FLAG_UTF8) === 0) fail('an entry name is not marked UTF-8');
	let name: string;
	try {
		name = UTF8.decode(bytes);
	} catch {
		fail('an entry name is not valid UTF-8');
	}
	return name;
}

function checkName(name: string): void {
	if (name.length === 0) fail('an entry has an empty name');
	if ([...name].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) {
		fail(`entry ${JSON.stringify(name)} has a control character`);
	}
	if (name.includes('\\')) fail(`entry ${JSON.stringify(name)} has a backslash`);
	if (name.startsWith('/') || /^[A-Za-z]:/u.test(name)) fail(`entry ${JSON.stringify(name)} is absolute`);
	if (name.split('/').includes('..')) fail(`entry ${JSON.stringify(name)} has a .. segment`);
}

function parseCentralDirectory(directory: Buffer, expected: number): Array<ZipEntry> {
	const entries: Array<ZipEntry> = [];
	const seen = new Set<string>();
	let position = 0;
	while (position < directory.length) {
		if (position + 46 > directory.length || directory.readUInt32LE(position) !== CENTRAL_SIGNATURE) {
			fail(`bad central directory header at ${position}`);
		}
		const flags = directory.readUInt16LE(position + 8);
		const method = directory.readUInt16LE(position + 10);
		const crc = directory.readUInt32LE(position + 16);
		let compressedSize = directory.readUInt32LE(position + 20);
		let uncompressedSize = directory.readUInt32LE(position + 24);
		const nameLength = directory.readUInt16LE(position + 28);
		const extraLength = directory.readUInt16LE(position + 30);
		const commentLength = directory.readUInt16LE(position + 32);
		const disk = directory.readUInt16LE(position + 34);
		let localHeaderOffset = directory.readUInt32LE(position + 42);
		const nameStart = position + 46;
		const extraStart = nameStart + nameLength;
		const next = extraStart + extraLength + commentLength;
		if (next > directory.length) fail('a central directory header runs past its end');
		const nameBytes = Buffer.from(directory.subarray(nameStart, extraStart));
		const name = decodeName(nameBytes, flags);
		checkName(name);
		const key = nameBytes.toString('hex');
		if (seen.has(key)) fail(`entry ${JSON.stringify(name)} appears twice`);
		seen.add(key);
		if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0 || method === METHOD_AES) {
			fail(`entry ${JSON.stringify(name)} is encrypted`);
		}
		const extra = directory.subarray(extraStart, extraStart + extraLength);
		let extraPosition = 0;
		while (extraPosition + 4 <= extra.length) {
			const id = extra.readUInt16LE(extraPosition);
			const length = extra.readUInt16LE(extraPosition + 2);
			const body = extra.subarray(extraPosition + 4, extraPosition + 4 + length);
			if (body.length !== length) fail(`entry ${JSON.stringify(name)} has a truncated extra field`);
			if (id === ZIP64_EXTRA_ID) {
				let field = 0;
				const take = (what: string): number => {
					if (field + 8 > body.length) fail(`entry ${JSON.stringify(name)} has a short zip64 field`);
					const value = toSafeNumber(body.readBigUInt64LE(field), what);
					field += 8;
					return value;
				};
				if (uncompressedSize === 0xffffffff) uncompressedSize = take('uncompressed size');
				if (compressedSize === 0xffffffff) compressedSize = take('compressed size');
				if (localHeaderOffset === 0xffffffff) localHeaderOffset = take('local header offset');
			}
			extraPosition += 4 + length;
		}
		if (disk !== 0 && disk !== 0xffff) fail('multi-disk zips are not supported');
		if (!name.endsWith('/')) {
			if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
				fail(`entry ${JSON.stringify(name)} uses compression method ${method}`);
			}
			entries.push({nameBytes, name, method, crc, compressedSize, uncompressedSize, localHeaderOffset});
		}
		position = next;
	}
	if (seen.size !== expected) fail(`the central directory lists ${seen.size} entries, the end record says ${expected}`);
	return entries;
}

async function hashEntry(handle: Awaited<ReturnType<typeof open>>, fileSize: number, entry: ZipEntry): Promise<string> {
	const label = JSON.stringify(entry.name);
	if (entry.localHeaderOffset + 30 > fileSize) fail(`entry ${label} starts past the end of the file`);
	const local = await readAt(handle, entry.localHeaderOffset, 30);
	if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) fail(`entry ${label} has no local header`);
	const dataStart = entry.localHeaderOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
	if (dataStart + entry.compressedSize > fileSize) fail(`entry ${label} runs past the end of the file`);
	const hash = createHash('sha256');
	let produced = 0;
	let checksum = 0;
	if (entry.compressedSize > 0) {
		const source = handle.createReadStream({
			start: dataStart,
			end: dataStart + entry.compressedSize - 1,
			highWaterMark: 1 << 20,
			autoClose: false,
		});
		const sink = async (chunks: AsyncIterable<Buffer>): Promise<void> => {
			for await (const chunk of chunks) {
				produced += chunk.length;
				if (produced > entry.uncompressedSize) fail(`entry ${label} is larger than its declared size`);
				hash.update(chunk);
				checksum = crc32(chunk, checksum);
			}
		};
		try {
			if (entry.method === METHOD_DEFLATE) {
				await pipeline(source, createInflateRaw(), sink);
			} else {
				await pipeline(source, sink);
			}
		} catch (error) {
			// zlib errors (Z_DATA_ERROR, Z_BUF_ERROR) mean bad compressed data. File I/O errors stay as they are,
			// so the caller can tell a bad package from a file it could not read.
			if (isZlibError(error)) fail(`entry ${label} has bad deflate data: ${String(error)}`);
			throw error;
		}
	}
	if (produced !== entry.uncompressedSize)
		fail(`entry ${label} is ${produced} bytes, declared ${entry.uncompressedSize}`);
	if (checksum >>> 0 !== entry.crc >>> 0) fail(`entry ${label} fails its CRC-32`);
	return hash.digest('hex');
}

// Throws InvalidNupkgError for a zip it will not digest: a duplicate, empty, absolute or drive-letter name,
// a backslash, a .. segment, a control character, a non-ASCII name without the UTF-8 flag, invalid UTF-8,
// an encrypted entry, compression other than stored or deflate, or a damaged container. Errors opening or
// reading the file are thrown as they are.
export async function nupkgContentDigest(file: string): Promise<string> {
	const handle = await open(file, 'r');
	try {
		const fileSize = (await handle.stat()).size;
		const directory = await findCentralDirectory(handle, fileSize);
		const entries = parseCentralDirectory(await readAt(handle, directory.offset, directory.size), directory.entries);
		entries.sort((left, right) => Buffer.compare(left.nameBytes, right.nameBytes));
		const digest = createHash('sha256');
		for (const entry of entries) {
			const entryDigest = await hashEntry(handle, fileSize, entry);
			digest.update(entry.nameBytes);
			digest.update(`\t${entryDigest}\n`, 'utf8');
		}
		return digest.digest('hex');
	} finally {
		await handle.close();
	}
}
