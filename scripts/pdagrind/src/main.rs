use curve25519_dalek::edwards::CompressedEdwardsY;
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

const PROGRAM_B58: &str = "AnseMvrDzsJs3hGUEMPZku5jn76grMj8eZFM7rKMrPJQ";
const BASE_SEED: &[u8] = b"treasury";
const PREFIX: &str = "Ansem";
const PDA_MARKER: &[u8] = b"ProgramDerivedAddress";

fn on_curve(bytes: &[u8; 32]) -> bool {
    CompressedEdwardsY::from_slice(bytes)
        .ok()
        .and_then(|c| c.decompress())
        .is_some()
}

// returns (pda_bytes, bump) for the canonical PDA of [BASE_SEED, nonce]
fn find_pda(nonce: &[u8; 8], program: &[u8; 32]) -> ([u8; 32], u8) {
    let mut bump: i32 = 255;
    while bump >= 0 {
        let mut h = Sha256::new();
        h.update(BASE_SEED);
        h.update(nonce);
        h.update([bump as u8]);
        h.update(program);
        h.update(PDA_MARKER);
        let out: [u8; 32] = h.finalize().into();
        if !on_curve(&out) {
            return (out, bump as u8);
        }
        bump -= 1;
    }
    unreachable!()
}

fn main() {
    let program: [u8; 32] = bs58::decode(PROGRAM_B58)
        .into_vec()
        .unwrap()
        .try_into()
        .unwrap();
    println!("grinding treasury PDA of {} starting with '{}' ...", PROGRAM_B58, PREFIX);

    let found = AtomicBool::new(false);
    let counter = AtomicU64::new(0);
    let chunk: u64 = 1_000_000;

    (0u64..u64::MAX).into_par_iter().for_each(|start_block| {
        if found.load(Ordering::Relaxed) {
            return;
        }
        let base = start_block.wrapping_mul(chunk);
        for i in 0..chunk {
            if found.load(Ordering::Relaxed) {
                return;
            }
            let nonce = base.wrapping_add(i);
            let nb = nonce.to_le_bytes();
            let (pda, bump) = find_pda(&nb, &program);
            let s = bs58::encode(&pda).into_string();
            if s.starts_with(PREFIX) {
                if !found.swap(true, Ordering::Relaxed) {
                    println!("\nFOUND!");
                    println!("  nonce (u64 LE) = {}", nonce);
                    println!("  nonce_bytes    = {:?}", nb);
                    println!("  bump           = {}", bump);
                    println!("  treasury PDA   = {}", s);
                }
                return;
            }
        }
        let c = counter.fetch_add(chunk, Ordering::Relaxed);
        if (c / chunk) % 20 == 0 {
            eprintln!("  ~{}M tried ...", c / 1_000_000);
        }
    });
}
