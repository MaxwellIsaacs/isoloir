import { assertFieldHex, type FieldHex } from './field.js';

export const DEPTH = 16;
export const EMPTY_LEAF: FieldHex = `0x${'00'.repeat(32)}`;
const CAPACITY = 2 ** DEPTH;

interface Hasher {
  pedersen(inputs: FieldHex[]): Promise<FieldHex>;
}

/**
 * Append-only Merkle tree: depth 16, empty leaf 0, node = pedersen([left, right]).
 * Every node that has ever been computed is kept, so `insert` costs exactly 16 hashes
 * and `path` costs none.
 */
export class MerkleTree {
  private readonly levels: FieldHex[][] = Array.from({ length: DEPTH + 1 }, () => []);
  private readonly byLeaf = new Map<FieldHex, number>();
  private count = 0;

  private constructor(
    private readonly zk: Hasher,
    private readonly zeros: FieldHex[],
  ) {}

  static async create(zk: Hasher): Promise<MerkleTree> {
    const zeros: FieldHex[] = [EMPTY_LEAF];
    for (let i = 0; i < DEPTH; i++) {
      const z = zeros[i]!;
      zeros.push(await zk.pedersen([z, z]));
    }
    return new MerkleTree(zk, zeros);
  }

  static async fromLeaves(zk: Hasher, leaves: FieldHex[]): Promise<{ tree: MerkleTree; roots: FieldHex[] }> {
    const tree = await MerkleTree.create(zk);
    const roots: FieldHex[] = [];
    for (const leaf of leaves) roots.push((await tree.insert(leaf)).root);
    return { tree, roots };
  }

  private node(level: number, index: number): FieldHex {
    return this.levels[level]![index] ?? this.zeros[level]!;
  }

  async insert(leaf: FieldHex): Promise<{ index: number; root: FieldHex }> {
    assertFieldHex(leaf, 'leaf');
    if (this.count >= CAPACITY) throw new RangeError('merkle tree is full');
    const index = this.count;
    // Compute everything first, commit after, so a failing hash leaves the tree unchanged.
    const updates: FieldHex[] = [leaf];
    let cur = leaf;
    for (let l = 0; l < DEPTH; l++) {
      const i = index >> l;
      const sib = i % 2 === 0 ? this.node(l, i + 1) : this.node(l, i - 1);
      cur = await this.zk.pedersen(i % 2 === 0 ? [cur, sib] : [sib, cur]);
      updates.push(cur);
    }
    for (let l = 0; l <= DEPTH; l++) this.levels[l]![index >> l] = updates[l]!;
    if (!this.byLeaf.has(leaf)) this.byLeaf.set(leaf, index);
    this.count++;
    return { index, root: cur };
  }

  root(): FieldHex {
    return this.node(DEPTH, 0);
  }

  size(): number {
    return this.count;
  }

  path(index: number): FieldHex[] {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) throw new RangeError('no such leaf');
    const out: FieldHex[] = [];
    for (let l = 0; l < DEPTH; l++) out.push(this.node(l, (index >> l) ^ 1));
    return out;
  }

  has(leaf: FieldHex): boolean {
    return this.byLeaf.has(leaf);
  }

  indexOf(leaf: FieldHex): number {
    return this.byLeaf.get(leaf) ?? -1;
  }
}
