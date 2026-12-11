//! zkVM guest: proves "this PQ signature over `digest` verifies under the key whose
//! keccak256 is `keyCommitment`", and commits abi.encode(scheme, keyCommitment, digest).
#![no_main]
sp1_zkvm::entrypoint!(main);

pub fn main() {
    let scheme = sp1_zkvm::io::read::<u8>();
    let digest = sp1_zkvm::io::read::<[u8; 32]>();
    let public_key = sp1_zkvm::io::read_vec();
    let signature = sp1_zkvm::io::read_vec();

    let commitment = noxium_pq_core::verify(scheme, &public_key, &digest, &signature)
        .expect("post-quantum signature does not verify");

    sp1_zkvm::io::commit_slice(&noxium_pq_core::public_values(scheme, &commitment, &digest));
}
