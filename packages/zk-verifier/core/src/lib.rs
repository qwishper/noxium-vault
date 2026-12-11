//! Verification logic proven inside the zkVM.
//!
//! Public values committed by the guest: abi.encode(uint8 scheme, bytes32 keyCommitment, bytes32 digest),
//! exactly what `SP1PQVerifier.sol` reconstructs on-chain.
#![no_std]

use tiny_keccak::{Hasher, Keccak};

pub const CONTEXT: &[u8] = b"noxium/v1";
pub const SCHEME_ML_DSA_65: u8 = 0;
pub const SCHEME_SLH_DSA_128S: u8 = 1;

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    UnknownScheme,
    BadPublicKey,
    BadSignature,
    InvalidSignature,
}

pub fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut k = Keccak::v256();
    let mut out = [0u8; 32];
    k.update(data);
    k.finalize(&mut out);
    out
}

/// Verifies `signature` over the 32-byte `digest` with context "noxium/v1" and returns
/// the key commitment keccak256(public_key) on success.
pub fn verify(scheme: u8, public_key: &[u8], digest: &[u8; 32], signature: &[u8]) -> Result<[u8; 32], Error> {
    let ok = match scheme {
        SCHEME_ML_DSA_65 => {
            use fips204::ml_dsa_65::{PublicKey, PK_LEN, SIG_LEN};
            use fips204::traits::{SerDes, Verifier};
            let pk: [u8; PK_LEN] = public_key.try_into().map_err(|_| Error::BadPublicKey)?;
            let sig: [u8; SIG_LEN] = signature.try_into().map_err(|_| Error::BadSignature)?;
            let pk = PublicKey::try_from_bytes(pk).map_err(|_| Error::BadPublicKey)?;
            pk.verify(digest, &sig, CONTEXT)
        }
        SCHEME_SLH_DSA_128S => {
            use fips205::slh_dsa_sha2_128s::{PublicKey, PK_LEN, SIG_LEN};
            use fips205::traits::{SerDes, Verifier};
            let pk: [u8; PK_LEN] = public_key.try_into().map_err(|_| Error::BadPublicKey)?;
            let sig: [u8; SIG_LEN] = signature.try_into().map_err(|_| Error::BadSignature)?;
            let pk = PublicKey::try_from_bytes(&pk).map_err(|_| Error::BadPublicKey)?;
            pk.verify(digest, &sig, CONTEXT)
        }
        _ => return Err(Error::UnknownScheme),
    };
    if ok {
        Ok(keccak256(public_key))
    } else {
        Err(Error::InvalidSignature)
    }
}

/// ABI encoding of (uint8 scheme, bytes32 keyCommitment, bytes32 digest): 96 bytes.
pub fn public_values(scheme: u8, commitment: &[u8; 32], digest: &[u8; 32]) -> [u8; 96] {
    let mut out = [0u8; 96];
    out[31] = scheme;
    out[32..64].copy_from_slice(commitment);
    out[64..96].copy_from_slice(digest);
    out
}
