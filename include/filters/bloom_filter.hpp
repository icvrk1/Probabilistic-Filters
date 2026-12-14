// bloom_filter.hpp — klasični Bloom filter (Bloom, 1970).
//
// Struktura: niz od m bita i k hash funkcija.
//   insert(x):   postavi bite h_1(x), ..., h_k(x) na 1
//   contains(x): vrati true ako su svi biti h_i(x) jednaki 1
//
// Lažno negativnih odgovora nema; vjerovatnoća lažno pozitivnog odgovora
// nakon n umetanja je približno  eps = (1 - e^{-k n / m})^k,  a minimalna je
// za k = (m/n) ln 2, kada iznosi eps ≈ 0.6185^{m/n}.
//
// Umjesto k nezavisnih hash funkcija koristi se "dvostruko heširanje"
// (Kirsch & Mitzenmacher, 2006): h_i(x) = h1(x) + i * h2(x), što asimptotski
// ne mijenja vjerovatnoću greške, a traži samo jedan 64-bitni hash.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

#include "hash.hpp"

namespace filters {

class BloomFilter {
public:
    // Filter za n ključeva sa zadatim brojem bita po ključu.
    // k = 0 znači: izaberi optimalan broj hash funkcija round(bpk * ln 2).
    BloomFilter(size_t expected_keys, double bits_per_key, unsigned k = 0,
                uint64_t seed = 0x5eed'b100'0000'0001ULL)
        : seed_(seed) {
        // Pozitivan oblik uslova (!(x > 0)) odbacuje i NaN, za koji su sva poređenja netačna.
        if (!(bits_per_key > 0) || !std::isfinite(bits_per_key))
            throw std::invalid_argument("bits_per_key mora biti konačan broj > 0");
        if (expected_keys == 0) expected_keys = 1;
        const double bits = std::ceil(expected_keys * bits_per_key);
        if (bits >= 0x1p63) throw std::length_error("Bloom filter: previše bita");
        num_bits_ = std::max<uint64_t>(64, static_cast<uint64_t>(bits));
        k_ = k != 0 ? k : optimal_k(bits_per_key);
        words_.assign((num_bits_ + 63) / 64, 0);
    }

    // Filter dimenzionisan prema ciljanoj vjerovatnoći lažno pozitivnog odgovora:
    // m/n = -ln(eps) / (ln 2)^2.
    static BloomFilter with_fpr(size_t expected_keys, double target_fpr) {
        if (!(target_fpr > 0 && target_fpr < 1)) throw std::invalid_argument("fpr mora biti u (0,1)");
        const double ln2 = std::log(2.0);
        return BloomFilter(expected_keys, -std::log(target_fpr) / (ln2 * ln2));
    }

    static unsigned optimal_k(double bits_per_key) {
        return std::max(1u, static_cast<unsigned>(std::lround(bits_per_key * std::log(2.0))));
    }

    // Teorijska vjerovatnoća lažno pozitivnog odgovora za n umetnutih ključeva.
    double theoretical_fpr(size_t n) const {
        return std::pow(1.0 - std::exp(-static_cast<double>(k_) * n / num_bits_), k_);
    }

    void insert(uint64_t key) noexcept {
        ProbeSequence probe(mix64(key, seed_));
        for (unsigned i = 0; i < k_; ++i) set_bit(probe.next(num_bits_));
        ++count_;
    }

    bool contains(uint64_t key) const noexcept {
        ProbeSequence probe(mix64(key, seed_));
        for (unsigned i = 0; i < k_; ++i) {
            // Jedan bit 0 dovoljan je dokaz: da je x umetnut, taj bit bi bio 1.
            if (!test_bit(probe.next(num_bits_))) return false;
        }
        return true;  // svih k bita je 1: "vjerovatno da"
    }

    // Izgradnja iz gotovog skupa ključeva (zajednički interfejs sa Xor filterom).
    static BloomFilter build(const std::vector<uint64_t>& keys, double bits_per_key) {
        BloomFilter f(keys.size(), bits_per_key);
        for (uint64_t k : keys) f.insert(k);
        return f;
    }

    // Udio bita postavljenih na 1 (korisno za analizu: optimum je ~50%).
    double fill_ratio() const noexcept {
        uint64_t ones = 0;
        for (uint64_t w : words_) ones += static_cast<uint64_t>(__builtin_popcountll(w));
        return static_cast<double>(ones) / num_bits_;
    }

    size_t size_in_bytes() const noexcept { return (num_bits_ + 7) / 8; }
    uint64_t num_bits() const noexcept { return num_bits_; }
    unsigned num_hashes() const noexcept { return k_; }
    size_t count() const noexcept { return count_; }
    std::string name() const { return "Bloom(k=" + std::to_string(k_) + ")"; }

private:
    // k pozicija bita za jedan ključ, dvostrukim heširanjem: pozicija i je
    // reduce(h1 + i·h2). Oba dijela dolaze iz istog 64-bitnog hash-a:
    //   h1 = hash,  h2 = hash rotiran za 32 bita.
    // reduce64 koristi gornje bite zbira, a gornji biti h2 su donji biti h1 —
    // tako su početak i korak (praktično) nezavisni.
    struct ProbeSequence {
        uint64_t position_hash;
        uint64_t step;

        explicit ProbeSequence(uint64_t hash) noexcept
            // Korak je neparan, dakle nikad 0: sa korakom 0 svih k pozicija bi se poklopilo.
            : position_hash(hash), step(rotl64(hash, 32) | 1) {}

        // Sljedeća pozicija u [0, num_bits); sabiranje je po modulu 2^64.
        uint64_t next(uint64_t num_bits) noexcept {
            const uint64_t pos = reduce64(position_hash, num_bits);
            position_hash += step;
            return pos;
        }
    };

    // Bitovi su spakovani u 64-bitne riječi: bit `pos` je u riječi pos / 64,
    // na poziciji pos % 64 unutar nje.
    static size_t word_of(uint64_t pos) noexcept { return static_cast<size_t>(pos >> 6); }
    static uint64_t mask_of(uint64_t pos) noexcept { return uint64_t{1} << (pos & 63); }

    void set_bit(uint64_t pos) noexcept { words_[word_of(pos)] |= mask_of(pos); }
    bool test_bit(uint64_t pos) const noexcept { return (words_[word_of(pos)] & mask_of(pos)) != 0; }

    uint64_t seed_;
    uint64_t num_bits_ = 0;
    unsigned k_ = 0;
    size_t count_ = 0;
    std::vector<uint64_t> words_;
};

}  // namespace filters
