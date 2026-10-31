// SPDX-License-Identifier: AGPL-3.0-or-later

// Test helper: writes small zips with a chosen entry order, compression and container layout.

import {crc32, deflateRawSync} from 'node:zlib';

export interface TestEntry {
	readonly name: string;
	readonly data?: Buffer;
	readonly method?: 0 | 8;
	readonly flags?: number;
	readonly comment?: string;
}

export interface ZipOptions {
	// Writes sizes and offsets as 0xFFFFFFFF with a zip64 extra field, and adds the zip64 end records.
	readonly zip64?: boolean;
	readonly prefix?: Buffer;
	readonly archiveComment?: string;
}

function u16(value: number): Buffer {
	const buffer = Buffer.alloc(2);
	buffer.writeUInt16LE(value);
	return buffer;
}

function u32(value: number): Buffer {
	const buffer = Buffer.alloc(4);
	buffer.writeUInt32LE(value >>> 0);
	return buffer;
}

function u64(value: number): Buffer {
	const buffer = Buffer.alloc(8);
	buffer.writeBigUInt64LE(BigInt(value));
	return buffer;
}

export function buildZip(entries: ReadonlyArray<TestEntry>, options: ZipOptions = {}): Buffer {
	const locals: Array<Buffer> = [options.prefix ?? Buffer.alloc(0)];
	const centrals: Array<Buffer> = [];
	let offset = locals[0].length;
	for (const entry of entries) {
		const data = entry.data ?? Buffer.alloc(0);
		const method = entry.method ?? 8;
		const body = method === 8 ? deflateRawSync(data) : data;
		const name = Buffer.from(entry.name, 'utf8');
		const flags = (entry.flags ?? 0) | (name.some((byte) => byte >= 0x80) ? 0x0800 : 0);
		const crc = crc32(data);
		const local = Buffer.concat([
			u32(0x04034b50),
			u16(20),
			u16(flags),
			u16(method),
			u16(0),
			u16(0x5a21),
			u32(crc),
			u32(body.length),
			u32(data.length),
			u16(name.length),
			u16(0),
			name,
		]);
		const extra = options.zip64
			? Buffer.concat([u16(0x0001), u16(24), u64(data.length), u64(body.length), u64(offset)])
			: Buffer.alloc(0);
		const comment = Buffer.from(entry.comment ?? '', 'utf8');
		centrals.push(
			Buffer.concat([
				u32(0x02014b50),
				u16(45),
				u16(20),
				u16(flags),
				u16(method),
				u16(0),
				u16(0x5a21),
				u32(crc),
				u32(options.zip64 ? 0xffffffff : body.length),
				u32(options.zip64 ? 0xffffffff : data.length),
				u16(name.length),
				u16(extra.length),
				u16(comment.length),
				u16(0),
				u16(0),
				u32(0),
				u32(options.zip64 ? 0xffffffff : offset),
				name,
				extra,
				comment,
			]),
		);
		locals.push(local, body);
		offset += local.length + body.length;
	}
	const central = Buffer.concat(centrals);
	const tail: Array<Buffer> = [];
	if (options.zip64) {
		const recordOffset = offset + central.length;
		tail.push(
			Buffer.concat([
				u32(0x06064b50),
				u64(44),
				u16(45),
				u16(45),
				u32(0),
				u32(0),
				u64(entries.length),
				u64(entries.length),
				u64(central.length),
				u64(offset),
			]),
			Buffer.concat([u32(0x07064b50), u32(0), u64(recordOffset), u32(1)]),
		);
	}
	const archiveComment = Buffer.from(options.archiveComment ?? '', 'utf8');
	tail.push(
		Buffer.concat([
			u32(0x06054b50),
			u16(0),
			u16(0),
			u16(options.zip64 ? 0xffff : entries.length),
			u16(options.zip64 ? 0xffff : entries.length),
			u32(options.zip64 ? 0xffffffff : central.length),
			u32(options.zip64 ? 0xffffffff : offset),
			u16(archiveComment.length),
			archiveComment,
		]),
	);
	return Buffer.concat([...locals, central, ...tail]);
}
