// hash.hpp — zajedničke hash funkcije i pomoćne rutine za sve filtere.
//
// Svi filteri rade nad 64-bitnim ključevima. Proizvoljni podaci (stringovi,
// URL-ovi, ...) se prvo svedu na 64-bitni ključ funkcijom hash_bytes(), a
// filter zatim ključ još jednom "izmiješa" sa svojim seed-om (mix64).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace filters {

// Finalizator iz MurmurHash3 (fmix64). Bijekcija na 64-bitnim vrijednostima
// sa dobrim "avalanche" svojstvom: promjena jednog ulaznog bita mijenja
// u prosjeku pola izlaznih bita.
constexpr uint64_t murmur64(uint64_t h) noexcept {
    h ^= h >> 33;
    h *= 0xff51afd7ed558ccdULL;
    h ^= h >> 33;
    h *= 0xc4ceb9fe1a85ec53ULL;
    h ^= h >> 33;
    return h;
}

// Hash ključa sa seed-om. Različiti seed-ovi daju (praktično) nezavisne
// hash funkcije, što koriste Xor i Cuckoo filter (ponovni pokušaj izgradnje).
// Pošto je murmur64 bijekcija, različiti ključevi uvijek daju različit hash.
constexpr uint64_t mix64(uint64_t key, uint64_t seed) noexcept {
    return murmur64(key + seed);
}

// Rotacija ulijevo: biti koji "ispadnu" lijevo vraćaju se zdesna. Tako iz
// jednog 64-bitnog hash-a dobijamo više različitih 32-bitnih "pogleda".
// Maskiranje sa & 63 sprječava pomak za 64 bita (nedefinisano u C++-u za r = 0).
constexpr uint64_t rotl64(uint64_t x, unsigned r) noexcept {
    r &= 63;
    return (x << r) | (x >> ((64 - r) & 63));
}

// Donja i gornja polovina 64-bitnog hash-a: dva nezavisna 32-bitna hash-a
// po cijeni jednog.
constexpr uint32_t low32(uint64_t h) noexcept { return static_cast<uint32_t>(h); }
constexpr uint32_t high32(uint64_t h) noexcept { return static_cast<uint32_t>(h >> 32); }

// "Fast range" (Lemire, 2016): preslikava 32-bitni hash u [0, n) bez skupe
// operacije modulo. hash / 2^32 je razlomak u [0, 1), pa je hash · n / 2^32
// broj u [0, n) — a dijeljenje sa 2^32 je samo pomak udesno za 32.
constexpr uint32_t reduce32(uint32_t hash, uint32_t n) noexcept {
    return static_cast<uint32_t>((static_cast<uint64_t>(hash) * n) >> 32);
}

// 64-bitna varijanta za vrlo velike nizove (Bloom filter s > 2^32 bita);
// proizvod 64 × 64 bita treba 128-bitni međurezultat.
__extension__ typedef unsigned __int128 uint128_t;  // GCC/Clang proširenje
inline uint64_t reduce64(uint64_t hash, uint64_t n) noexcept {
    return static_cast<uint64_t>((static_cast<uint128_t>(hash) * n) >> 64);
}

// FNV-1a + murmur finalizator: jednostavan i dovoljno kvalitetan hash
// proizvoljnog niza bajtova u 64-bitni ključ.
inline uint64_t hash_bytes(std::string_view s) noexcept {
    uint64_t h = 0xcbf29ce484222325ULL;  // FNV offset basis
    for (unsigned char c : s) {
        h ^= c;
        h *= 0x100000001b3ULL;  // FNV prime
    }
    return murmur64(h ^ s.size());
}

// SplitMix64 — brz generator pseudoslučajnih brojeva (za seed-ove i testove).
class SplitMix64 {
public:
    explicit SplitMix64(uint64_t seed) noexcept : state_(seed) {}
    uint64_t next() noexcept {
        uint64_t z = (state_ += 0x9e3779b97f4a7c15ULL);
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return z ^ (z >> 31);
    }
    uint64_t operator()() noexcept { return next(); }

private:
    uint64_t state_;
};

}  // namespace filters
