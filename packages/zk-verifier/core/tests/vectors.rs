use noxium_pq_core::{public_values, verify, Error};
use serde_json::Value;

fn h(v: &Value) -> Vec<u8> {
    hex::decode(v.as_str().unwrap().trim_start_matches("0x")).unwrap()
}
fn d32(v: &Value) -> [u8; 32] {
    h(v).try_into().unwrap()
}

fn load() -> Value {
    serde_json::from_str(include_str!("vectors.json")).unwrap()
}

#[test]
fn ml_dsa_65_signature_from_typescript_verifies() {
    let v = load();
    let s = &v["mldsa"];
    let c = verify(0, &h(&s["publicKey"]), &d32(&s["digest"]), &h(&s["signature"])).unwrap();
    assert_eq!(c.to_vec(), h(&s["keyCommitment"]));
    assert_eq!(c.to_vec(), h(&v["commitments"]["masterKey"]));
}

#[test]
fn slh_dsa_128s_signature_from_typescript_verifies() {
    let v = load();
    let s = &v["slhdsa"];
    let c = verify(1, &h(&s["publicKey"]), &d32(&s["digest"]), &h(&s["signature"])).unwrap();
    assert_eq!(c.to_vec(), h(&v["commitments"]["recoveryKey"]));
}

#[test]
fn tampered_digest_is_rejected() {
    let v = load();
    let s = &v["mldsa"];
    let mut d = d32(&s["digest"]);
    d[0] ^= 1;
    assert_eq!(verify(0, &h(&s["publicKey"]), &d, &h(&s["signature"])), Err(Error::InvalidSignature));
}

#[test]
fn wrong_scheme_and_bad_lengths_are_rejected() {
    let v = load();
    let s = &v["mldsa"];
    assert!(verify(1, &h(&s["publicKey"]), &d32(&s["digest"]), &h(&s["signature"])).is_err());
    assert_eq!(verify(0, &[0u8; 10], &[0u8; 32], &[0u8; 10]), Err(Error::BadPublicKey));
    assert_eq!(verify(7, &[], &[0u8; 32], &[]), Err(Error::UnknownScheme));
}

#[test]
fn public_values_layout_matches_abi_encode() {
    let pv = public_values(1, &[0xaa; 32], &[0xbb; 32]);
    assert_eq!(pv[31], 1);
    assert!(pv[..31].iter().all(|b| *b == 0));
    assert_eq!(&pv[32..64], &[0xaa; 32]);
    assert_eq!(&pv[64..], &[0xbb; 32]);
}
