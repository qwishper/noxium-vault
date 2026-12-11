// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title SLH-DSA-SHA2-128s verification (FIPS 205, pure mode with context)
/// @notice Stateless hash-based signature check using only the SHA-256 precompile (0x02).
///         Parameters: n=16, h=63, d=7, h'=9, a=12, k=14, lg_w=4, len=35, m=30. Signature 7856 bytes.
/// @dev    Algorithm numbers refer to FIPS 205. Every hash is
///         Trunc_16(SHA-256(PK.seed || 0^48 || ADRSc || M)) (Section 11.2.1, security category 1).
///         A scratch buffer holds [PK.seed | zeros (64) | ADRSc (22) | message]; ADRSc is written as one
///         word so it must be stored before the message bytes that follow it.
library SlhDsaSha2_128s {
    uint256 internal constant N = 16;
    uint256 internal constant PK_LEN = 32;
    uint256 internal constant SIG_LEN = 7856;

    uint256 private constant K = 14;
    uint256 private constant A = 12;
    uint256 private constant D = 7;
    uint256 private constant HP = 9; // h' = h/d
    uint256 private constant LEN = 35; // WOTS+ chains: len1 = 32, len2 = 3
    uint256 private constant FORS_SIG = K * (A + 1) * N; // 2912
    uint256 private constant XMSS_SIG = (HP + LEN) * N; // 704

    // ADRS types (FIPS 205 Section 4.2)
    uint256 private constant WOTS_HASH = 0;
    uint256 private constant WOTS_PK = 1;
    uint256 private constant TREE = 2;
    uint256 private constant FORS_TREE = 3;
    uint256 private constant FORS_ROOTS = 4;

    bytes32 private constant HI = 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000;

    /// @param pk      PK.seed (16) || PK.root (16)
    /// @param message the message M; signed as M' = 0x00 || len(ctx) || ctx || M (Alg. 24/22)
    function verify(bytes calldata pk, bytes memory ctx, bytes memory message, bytes calldata sig)
        internal
        view
        returns (bool)
    {
        if (pk.length != PK_LEN || sig.length != SIG_LEN || ctx.length > 255) return false;
        bytes32 seed;
        bytes32 root;
        bytes32 r;
        uint256 so;
        assembly {
            so := sig.offset
            seed := and(calldataload(pk.offset), HI)
            root := and(calldataload(add(pk.offset, 16)), HI)
            r := and(calldataload(sig.offset), HI)
        }

        // H_msg (Section 11.2.1): MGF1-SHA-256(R || PK.seed || SHA-256(R || PK.seed || PK.root || M'), 30)
        bytes32 inner = sha256(abi.encodePacked(bytes16(r), bytes16(seed), bytes16(root), uint8(0), uint8(ctx.length), ctx, message));
        uint256 dg = uint256(sha256(abi.encodePacked(bytes16(r), bytes16(seed), inner, uint32(0))));

        // digest = md (21 bytes) || idx_tree (7 bytes) || idx_leaf (2 bytes)  (Alg. 20)
        uint256 idxTree = (dg >> 32) & ((1 << 54) - 1);
        uint256 idxLeaf = (dg >> 16) & ((1 << 9) - 1);

        uint256 b = _buffer(seed);
        bytes32 forsPk = _forsPkFromSig(b, so + N, dg, idxTree, idxLeaf);
        return _htVerify(b, so + N + FORS_SIG, forsPk, idxTree, idxLeaf) == root;
    }

    // ------------------------------------------------------------------ internals

    function _buffer(bytes32 seed) private pure returns (uint256 b) {
        assembly {
            b := mload(0x40)
            // 64 (seed block) + 22 (ADRSc) + 35*16 (largest T_len input) + 32 slack
            mstore(0x40, add(b, 704))
            mstore(b, seed)
            mstore(add(b, 32), 0)
        }
    }

    /// Compressed address ADRSc (22 bytes) laid out in the top of a word.
    function _adrs(uint256 layer, uint256 tree, uint256 typ, uint256 kp, uint256 w2, uint256 w3)
        private
        pure
        returns (uint256)
    {
        return (layer << 248) | (tree << 184) | (typ << 176) | (kp << 144) | (w2 << 112) | (w3 << 80);
    }

    function _F(uint256 b, uint256 adrs, bytes32 x) private view returns (bytes32 out) {
        assembly {
            mstore(add(b, 64), adrs)
            mstore(add(b, 86), x)
            if iszero(staticcall(gas(), 2, b, 102, 0x00, 32)) { revert(0, 0) }
            out := and(mload(0x00), HI)
        }
    }

    function _H(uint256 b, uint256 adrs, bytes32 left, bytes32 right) private view returns (bytes32 out) {
        assembly {
            mstore(add(b, 64), adrs)
            mstore(add(b, 86), left)
            mstore(add(b, 102), right)
            if iszero(staticcall(gas(), 2, b, 118, 0x00, 32)) { revert(0, 0) }
            out := and(mload(0x00), HI)
        }
    }

    /// T_l over `count` 16-byte nodes kept one per word at `nodes`.
    function _T(uint256 b, uint256 adrs, uint256 nodes, uint256 count) private view returns (bytes32 out) {
        assembly {
            mstore(add(b, 64), adrs)
            for { let i := 0 } lt(i, count) { i := add(i, 1) } {
                mstore(add(add(b, 86), mul(i, 16)), mload(add(nodes, mul(i, 32))))
            }
            if iszero(staticcall(gas(), 2, b, add(86, mul(count, 16)), 0x00, 32)) { revert(0, 0) }
            out := and(mload(0x00), HI)
        }
    }

    function _cd(uint256 off) private pure returns (bytes32 v) {
        assembly {
            v := and(calldataload(off), HI)
        }
    }

    /// Alg. 17 fors_pkFromSig. md = the top 168 bits of `dg`, read as 14 indices of 12 bits (Alg. 4).
    function _forsPkFromSig(uint256 b, uint256 off, uint256 dg, uint256 idxTree, uint256 idxLeaf)
        private
        view
        returns (bytes32)
    {
        uint256 roots;
        assembly {
            roots := mload(0x40)
            mstore(0x40, add(roots, mul(K, 32)))
        }
        for (uint256 i; i < K; ++i) {
            uint256 leaf = (dg >> (256 - A * (i + 1))) & ((1 << A) - 1);
            uint256 o = off + i * (A + 1) * N;
            uint256 idx = (i << A) + leaf;
            bytes32 node = _F(b, _adrs(0, idxTree, FORS_TREE, idxLeaf, 0, idx), _cd(o));
            for (uint256 j; j < A; ++j) {
                bytes32 auth = _cd(o + N + j * N);
                idx >>= 1; // (idx even ? idx : idx - 1) / 2
                uint256 ad = _adrs(0, idxTree, FORS_TREE, idxLeaf, j + 1, idx);
                node = (leaf >> j) & 1 == 0 ? _H(b, ad, node, auth) : _H(b, ad, auth, node);
            }
            assembly {
                mstore(add(roots, mul(i, 32)), node)
            }
        }
        return _T(b, _adrs(0, idxTree, FORS_ROOTS, idxLeaf, 0, 0), roots, K);
    }

    /// Alg. 13 ht_verify (returns the computed root).
    function _htVerify(uint256 b, uint256 off, bytes32 node, uint256 idxTree, uint256 idxLeaf)
        private
        view
        returns (bytes32)
    {
        node = _xmssPkFromSig(b, off, node, 0, idxTree, idxLeaf);
        for (uint256 j = 1; j < D; ++j) {
            idxLeaf = idxTree & ((1 << HP) - 1);
            idxTree >>= HP;
            node = _xmssPkFromSig(b, off + j * XMSS_SIG, node, j, idxTree, idxLeaf);
        }
        return node;
    }

    /// Alg. 11 xmss_pkFromSig.
    function _xmssPkFromSig(uint256 b, uint256 off, bytes32 m, uint256 layer, uint256 tree, uint256 idx)
        private
        view
        returns (bytes32 node)
    {
        node = _wotsPkFromSig(b, off, m, layer, tree, idx);
        uint256 auth = off + LEN * N;
        uint256 ti = idx;
        for (uint256 k; k < HP; ++k) {
            ti >>= 1;
            uint256 ad = _adrs(layer, tree, TREE, 0, k + 1, ti);
            bytes32 a = _cd(auth + k * N);
            node = (idx >> k) & 1 == 0 ? _H(b, ad, node, a) : _H(b, ad, a, node);
        }
    }

    /// Alg. 8 wots_pkFromSig with Alg. 5 chain inlined.
    function _wotsPkFromSig(uint256 b, uint256 off, bytes32 m, uint256 layer, uint256 tree, uint256 kp)
        private
        view
        returns (bytes32)
    {
        uint256 tmp;
        assembly {
            tmp := mload(0x40)
            mstore(0x40, add(tmp, mul(LEN, 32)))
        }
        uint256 msgv = uint256(m) >> 128; // 32 nibbles, most significant first
        uint256 csum;
        for (uint256 i; i < 32; ++i) {
            csum += 15 - ((msgv >> (124 - 4 * i)) & 15);
        }
        csum <<= 4; // (8 - (len2 * lg_w) % 8) % 8
        for (uint256 i; i < LEN; ++i) {
            uint256 digit = i < 32 ? (msgv >> (124 - 4 * i)) & 15 : (csum >> (12 - 4 * (i - 32))) & 15;
            bytes32 x = _cd(off + i * N);
            uint256 base = _adrs(layer, tree, WOTS_HASH, kp, i, 0);
            for (uint256 j = digit; j < 15; ++j) {
                x = _F(b, base | (j << 80), x);
            }
            assembly {
                mstore(add(tmp, mul(i, 32)), x)
            }
        }
        return _T(b, _adrs(layer, tree, WOTS_PK, kp, 0, 0), tmp, LEN);
    }
}
