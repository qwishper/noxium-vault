//! Noxium PQ verifier for Arbitrum Stylus (Robinhood Chain runs ArbOS 116 / Stylus v3).
//!
//! Implements `IPQVerifier.verify(uint8 scheme, bytes32 keyCommitment, bytes32 digest, bytes proof) returns (bool)`
//! where `proof = publicKey || signature` (fixed lengths per scheme). Returns true only if
//! keccak256(publicKey) == keyCommitment and the signature over `digest` (context "noxium/v1") is valid.
//! Written against the raw Stylus host ABI so the binary stays small; the crypto is the same
//! `noxium-pq-core` that is cross-checked against the TypeScript signer.
#![no_std]
#![no_main]

use noxium_pq_core::{verify, SCHEME_ML_DSA_65, SCHEME_SLH_DSA_128S};

#[link(wasm_import_module = "vm_hooks")]
extern "C" {
    fn read_args(dest: *mut u8);
    fn write_result(data: *const u8, len: usize);
    fn pay_for_memory_grow(pages: u16);
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// keccak256("verify(uint8,bytes32,bytes32,bytes)")[0..4]
pub const SELECTOR: [u8; 4] = [0xdb, 0xce, 0x17, 0xff];

const ML_PK: usize = 1952;
const ML_SIG: usize = 3309;
const SLH_PK: usize = 32;
const SLH_SIG: usize = 7856;
// 4 selector + 4 head words + length word + padded proof
const MAX_ARGS: usize = 4 + 32 * 5 + ML_PK + ML_SIG + 32;

static mut ARGS: [u8; MAX_ARGS + SLH_SIG] = [0; MAX_ARGS + SLH_SIG];

fn word_usize(w: &[u8]) -> Option<usize> {
    if w[..24].iter().any(|b| *b != 0) {
        return None;
    }
    let mut v = 0usize;
    for b in &w[24..32] {
        v = v.checked_mul(256)?.checked_add(*b as usize)?;
    }
    Some(v)
}

/// Pure decode + check, shared by the entrypoint and native tests. Ok(bool) is the ABI answer;
/// Err means malformed calldata (the call reverts).
pub fn handle(input: &[u8]) -> Result<bool, ()> {
    if input.len() < 4 + 32 * 5 || input[..4] != SELECTOR {
        return Err(());
    }
    let a = &input[4..];
    let scheme_w = &a[0..32];
    if scheme_w[..31].iter().any(|b| *b != 0) {
        return Err(());
    }
    let scheme = scheme_w[31];
    let commitment: [u8; 32] = a[32..64].try_into().map_err(|_| ())?;
    let digest: [u8; 32] = a[64..96].try_into().map_err(|_| ())?;
    let off = word_usize(&a[96..128]).ok_or(())?;
    let len_w = a.get(off..off.checked_add(32).ok_or(())?).ok_or(())?;
    let len = word_usize(len_w).ok_or(())?;
    let start = off + 32;
    let proof = a.get(start..start.checked_add(len).ok_or(())?).ok_or(())?;

    let pk_len = match scheme {
        SCHEME_ML_DSA_65 => ML_PK,
        SCHEME_SLH_DSA_128S => SLH_PK,
        _ => return Ok(false),
    };
    if proof.len() <= pk_len {
        return Ok(false);
    }
    let (pk, sig) = proof.split_at(pk_len);
    Ok(matches!(verify(scheme, pk, &digest, sig), Ok(c) if c == commitment))
}

#[no_mangle]
pub extern "C" fn user_entrypoint(len: usize) -> i32 {
    #[allow(static_mut_refs)]
    let buf = unsafe { &mut ARGS };
    if len > buf.len() {
        return 1;
    }
    unsafe { read_args(buf.as_mut_ptr()) };
    match handle(&buf[..len]) {
        Ok(ok) => {
            let mut out = [0u8; 32];
            out[31] = ok as u8;
            unsafe { write_result(out.as_ptr(), 32) };
            0
        }
        Err(()) => 1,
    }
}

/// Stylus activation requires the memory-grow hook to be imported.
#[no_mangle]
pub extern "C" fn mark_used() {
    unsafe { pay_for_memory_grow(0) };
    core::arch::wasm32::unreachable()
}
