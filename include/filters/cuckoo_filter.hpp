// cuckoo_filter.hpp — Cuckoo filter (Fan, Andersen, Kaminsky, Mitzenmacher, 2014).
//
// Struktura: m kanti (bucket-a), svaka sa b = 4 slota; u slot se upisuje
// f-bitni otisak (fingerprint) ključa. Svaki ključ ima dvije moguće kante:
//     i1 = h(x),   i2 = alt(i1, fp(x))
// gdje je alt() involucija (alt(alt(i, fp), fp) == i), pa se druga kanta
// može izračunati iz prve i samog otiska — bez poznavanja originalnog ključa
// ("partial-key cuckoo hashing"). To omogućava premještanje otisaka i BRISANJE.
//
// Original koristi i2 = i1 XOR h(fp), što zahtijeva da m bude stepen dvojke
// (pa popunjenost tabele varira između ~48% i ~96%). Ovdje koristimo
// i2 = (h(fp) - i1) mod m, što je takođe involucija, a radi za bilo koje m —
// tako filter uvijek možemo dimenzionisati na ~95% popunjenosti.
//
// Vjerovatnoća lažno pozitivnog odgovora: eps ≈ 1 - (1 - 1/(2^f - 1))^{2 b α}
// ≈ 2bα / 2^f, gdje je α popunjenost; zauzeće je f/α bita po ključu.
//
// Ograničenje (kao i u originalu): isti ključ se može umetnuti najviše
// 2b = 8 puta — sve kopije imaju isti otisak i iste dvije kante.
#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

#include "hash.hpp"
#include "packed_array.hpp"

namespace filters {

template <unsigned FP_BITS>
class CuckooFilter {
    static_assert(FP_BITS >= 2 && FP_BITS <= 32, "otisak mora imati 2..32 bita");

public:
    static constexpr unsigned kSlotsPerBucket = 4;
    static constexpr unsigned kMaxKicks = 500;
    static constexpr unsigned kMaxBuildAttempts = 10;  // vidi build()
    static constexpr unsigned kFingerprintBits = FP_BITS;
    static constexpr uint32_t kFpMask = PackedArray<FP_BITS>::kMask;
    static constexpr uint64_t kDefaultSeed = 0x5eed'c0c0'0000'0001ULL;

    // Kapacitet se računa tako da `expected_keys` ključeva daje popunjenost
    // `load_factor`. Za b = 4 umetanje praktično uvijek uspijeva do ~95% kada
    // je kanti mnogo; za male tabele (n < ~1000) maksimalna popunjenost više
    // varira, pa insert() rijetko (~1%) može prijaviti pun filter i ranije.
    explicit CuckooFilter(size_t expected_keys, double load_factor = 0.95, uint64_t seed = kDefaultSeed)
        : seed_(seed), rng_(seed ^ 0xabcdefULL) {
        // Pozitivan oblik uslova odbacuje i NaN, za koji su sva poređenja netačna.
        if (!(load_factor > 0 && load_factor <= 1)) throw std::invalid_argument("load_factor mora biti u (0,1]");
        if (expected_keys == 0) expected_keys = 1;
        const double buckets = std::ceil(expected_keys / (kSlotsPerBucket * load_factor));
        if (buckets > 4294967295.0) throw std::length_error("previše kanti za 32-bitni indeks");
        num_buckets_ = static_cast<uint32_t>(buckets);
        slots_.resize(static_cast<size_t>(num_buckets_) * kSlotsPerBucket);
    }

    // Umeće ključ. Vraća false samo ako je filter pun (prethodno umetanje
    // već je iscrplo kickove i zauzelo rezervni "victim" slot).
    bool insert(uint64_t key) {
        if (victim_.used) return false;
        const KeyHash k = hash_key(key);
        place_fingerprint(k.bucket, k.fp);
        return true;
    }

    bool contains(uint64_t key) const noexcept {
        const KeyHash k = hash_key(key);
        const uint32_t i2 = alternate_bucket(k.bucket, k.fp);
        // Namjerno bez grananja (| umjesto ||): uvijek se provjere obje kante,
        // pa procesor ne griješi u predviđanju skoka kada je ključ u drugoj kanti.
        return bucket_contains(k.bucket, k.fp) | bucket_contains(i2, k.fp) | victim_matches(k.bucket, i2, k.fp);
    }

    // Briše jednu kopiju ključa. Smije se pozvati samo za ključeve koji su
    // zaista umetnuti — inače se može obrisati tuđi otisak (lažno negativni).
    bool erase(uint64_t key) {
        const KeyHash k = hash_key(key);
        const uint32_t i2 = alternate_bucket(k.bucket, k.fp);
        if (remove_from_bucket(k.bucket, k.fp) || remove_from_bucket(i2, k.fp)) {
            --count_;
            reinsert_victim();  // oslobodio se slot: rezervni otisak može nazad u tabelu
            return true;
        }
        if (victim_matches(k.bucket, i2, k.fp)) {
            victim_.used = false;
            --count_;
            return true;
        }
        return false;
    }

    // Gradi filter iz skupa ključeva. Ako umetanje ne uspije (kod malih
    // tabela ~1% slučajeva), pokušamo ponovo s drugim seed-om, tj. drugim
    // rasporedom ključeva po kantama — isto kao kod Xor filtera. Za veliko n
    // prvi pokušaj (podrazumijevani seed) praktično uvijek uspijeva.
    static CuckooFilter build(const std::vector<uint64_t>& keys, double load_factor = 0.95) {
        SplitMix64 retry_seeds(kDefaultSeed);
        uint64_t seed = kDefaultSeed;
        for (unsigned attempt = 1; attempt <= kMaxBuildAttempts; ++attempt) {
            CuckooFilter f(keys.size(), load_factor, seed);
            if (f.insert_all(keys)) return f;
            seed = retry_seeds.next();
        }
        throw std::runtime_error("Cuckoo filter je pun (je li neki ključ ponovljen više od 8 puta?)");
    }

    double theoretical_fpr() const {
        const double per_slot = 1.0 / (static_cast<double>(kFpMask));  // otisci su u [1, 2^f - 1]
        return 1.0 - std::pow(1.0 - per_slot, 2.0 * kSlotsPerBucket * load_factor());
    }

    double load_factor() const noexcept {
        return static_cast<double>(count_) / (static_cast<double>(num_buckets_) * kSlotsPerBucket);
    }
    size_t count() const noexcept { return count_; }
    size_t capacity() const noexcept { return static_cast<size_t>(num_buckets_) * kSlotsPerBucket; }
    uint64_t total_kicks() const noexcept { return total_kicks_; }
    bool is_full() const noexcept { return victim_.used; }
    size_t size_in_bytes() const noexcept { return slots_.size_in_bytes(); }
    std::string name() const { return "Cuckoo" + std::to_string(FP_BITS); }

private:
    // ---- Heširanje ključa ----------------------------------------------------

    // Ključ se svodi na (primarna kanta, otisak); oba dolaze iz istog 64-bitnog
    // hash-a: donja polovina bira kantu, gornja daje otisak.
    struct KeyHash {
        uint32_t bucket;
        uint32_t fp;
    };

    KeyHash hash_key(uint64_t key) const noexcept {
        const uint64_t h = mix64(key, seed_);
        return {reduce32(low32(h), num_buckets_), make_fingerprint(high32(h))};
    }

    // Otisak je uniformno raspoređen u [1, 2^f - 1]; vrijednost 0 je
    // rezervisana za oznaku praznog slota.
    static uint32_t make_fingerprint(uint32_t hash) noexcept {
        if constexpr (FP_BITS == 32) {
            return hash + (hash == 0);  // jedino 0 se preslika u 1
        } else {
            return reduce32(hash, kFpMask) + 1;  // [0, 2^f - 2] pomjereno za 1
        }
    }

    // Druga kanta zavisi samo od prve kante i otiska, pa je znamo izračunati i
    // kada originalnog ključa više nema (pri izbacivanju i brisanju).
    // alt(i) = (g - i) mod m, gdje je g = hash(fp), je involucija:
    // alt(alt(i)) = g - (g - i) = i — iz bilo koje od dvije kante dobijemo drugu.
    uint32_t alternate_bucket(uint32_t bucket, uint32_t fp) const noexcept {
        const uint32_t g = reduce32(low32(murmur64(fp)), num_buckets_);
        return g >= bucket ? g - bucket : g + num_buckets_ - bucket;  // (g - bucket) mod m, bez negativnih
    }

    static size_t slot_index(uint32_t bucket, unsigned slot) noexcept {
        return static_cast<size_t>(bucket) * kSlotsPerBucket + slot;
    }

    // ---- Pretraga kante: 4 otiska jednim poređenjem (SWAR) ------------------
    //
    // SWAR = "SIMD within a register". Za f ≤ 16 cijela kanta (4·f ≤ 64 bita)
    // stane u jednu 64-bitnu riječ, npr. za f = 8:
    //     kanta              = [ s3 | s2 | s1 | s0 ]          (po 8 bita)
    //     fp u svakom polju  = [ fp | fp | fp | fp ]
    //     XOR                = [ s3^fp | ... | s0^fp ]   polje je 0 akko je si == fp
    // pa pitanje "je li fp u kanti?" postaje "ima li XOR nulto polje?".

    static constexpr unsigned kBucketBits = FP_BITS * kSlotsPerBucket;
    static constexpr bool kBucketFitsInWord = kBucketBits <= 64;
    static constexpr uint64_t kBucketMask = kBucketBits >= 64 ? ~uint64_t{0} : (uint64_t{1} << kBucketBits) - 1;
    static constexpr uint64_t kLowBits = kBucketMask / kFpMask;       // najniži bit svakog polja: 0..01 0..01 ...
    static constexpr uint64_t kHighBits = kLowBits << (FP_BITS - 1);  // najviši bit svakog polja: 10..0 10..0 ...

    bool bucket_contains(uint32_t bucket, uint32_t fp) const noexcept {
        if constexpr (kBucketFitsInWord) {
            return has_zero_field(load_bucket(bucket) ^ repeat_in_every_field(fp));
        } else {
            for (unsigned s = 0; s < kSlotsPerBucket; ++s)
                if (slots_.get(slot_index(bucket, s)) == fp) return true;
            return false;
        }
    }

    // Kanta kao jedna riječ (slot 0 na najnižim bitima). Kanta počinje na bitu
    // 4·f·bucket, što je uvijek 0 ili 4 bita od početka bajta, pa load_word
    // daje barem 60 ispravnih bita — dovoljno za 4·f ≤ 60; za f = 16 kanta
    // počinje tačno na granici bajta pa su ispravna sva 64 bita.
    uint64_t load_bucket(uint32_t bucket) const noexcept {
        return slots_.load_word(slot_index(bucket, 0)) & kBucketMask;
    }

    // fp ponovljen u sva 4 polja, npr. za f = 8: 0xAB -> 0xABABABAB.
    static uint64_t repeat_in_every_field(uint32_t fp) noexcept { return fp * kLowBits; }

    // Klasični trik "haszero" (Bit Twiddling Hacks): oduzimanje 1 od nultog
    // polja "posudi" i postavi mu najviši bit; & ~x odbaci polja kojima je
    // najviši bit već bio 1. Odgovor na pitanje "postoji li nulto polje" je
    // tačan — prvo nulto polje (gledano odozdo) nikad ne prima posudbu.
    static bool has_zero_field(uint64_t x) noexcept { return ((x - kLowBits) & ~x & kHighBits) != 0; }

    // ---- Umetanje i izbacivanje ("kukavičje" premještanje) -------------------

    bool try_insert_into_bucket(uint32_t bucket, uint32_t fp) noexcept {
        for (unsigned s = 0; s < kSlotsPerBucket; ++s) {
            const size_t slot = slot_index(bucket, s);
            if (slots_.get(slot) == 0) {  // 0 = prazan slot
                slots_.set(slot, fp);
                return true;
            }
        }
        return false;
    }

    bool remove_from_bucket(uint32_t bucket, uint32_t fp) noexcept {
        for (unsigned s = 0; s < kSlotsPerBucket; ++s) {
            const size_t slot = slot_index(bucket, s);
            if (slots_.get(slot) == fp) {
                slots_.set(slot, 0);
                return true;
            }
        }
        return false;
    }

    bool insert_all(const std::vector<uint64_t>& keys) {
        for (uint64_t k : keys)
            if (!insert(k)) return false;
        return true;
    }

    // Umeće otisak čija je jedna od dvije kante `bucket`.
    // Pretpostavka: rezervni (victim) slot je slobodan.
    void place_fingerprint(uint32_t bucket, uint32_t fp) {
        if (try_insert_into_bucket(bucket, fp) || try_insert_into_bucket(alternate_bucket(bucket, fp), fp)) {
            ++count_;
            return;
        }
        kick_out_until_placed(bucket, fp);
    }

    // Obje kante su pune. Otisak zauzme nasumičan slot, a izbačeni otisak seli
    // se u SVOJU drugu kantu (alternate_bucket); ponavljamo dok neki otisak ne
    // nađe slobodno mjesto ili ne potrošimo kMaxKicks pokušaja.
    void kick_out_until_placed(uint32_t bucket, uint32_t fp) {
        if (coin_flip()) bucket = alternate_bucket(bucket, fp);  // počni iz nasumične od dvije kante
        for (unsigned kick = 0; kick < kMaxKicks; ++kick) {
            fp = swap_with_random_slot(bucket, fp);  // sada nosimo izbačeni otisak ...
            bucket = alternate_bucket(bucket, fp);   // ... u njegovu drugu kantu
            ++total_kicks_;
            if (try_insert_into_bucket(bucket, fp)) {
                ++count_;
                return;
            }
        }
        // Nije uspjelo: posljednji izbačeni otisak čuvamo u rezervnom slotu da
        // ne bismo izgubili nijedan već umetnut ključ (nema lažno negativnih).
        victim_ = {true, bucket, fp};
        ++count_;
    }

    // Upiše fp u nasumičan slot kante i vrati otisak koji je tu bio.
    uint32_t swap_with_random_slot(uint32_t bucket, uint32_t fp) {
        const size_t slot = slot_index(bucket, random_slot());
        const uint32_t evicted = slots_.get(slot);
        slots_.set(slot, fp);
        return evicted;
    }

    bool coin_flip() noexcept { return rng_.next() & 1; }
    unsigned random_slot() noexcept { return static_cast<unsigned>(rng_.next() % kSlotsPerBucket); }

    // ---- Rezervni ("victim") slot ---------------------------------------------

    struct Victim {
        bool used = false;
        uint32_t bucket = 0;  // jedna od dvije kante kojima otisak pripada
        uint32_t fp = 0;
    };

    // Da li je rezervni otisak baš (fp, {i1, i2})? Dovoljno je da mu kanta bude
    // jedna od dvije: par kanti je potpuno određen jednom kantom i otiskom.
    bool victim_matches(uint32_t i1, uint32_t i2, uint32_t fp) const noexcept {
        return victim_.used & (victim_.fp == fp) & ((victim_.bucket == i1) | (victim_.bucket == i2));
    }

    void reinsert_victim() {
        if (!victim_.used) return;
        victim_.used = false;
        --count_;  // place_fingerprint ga ponovo uračunava
        place_fingerprint(victim_.bucket, victim_.fp);
    }

    uint64_t seed_;
    SplitMix64 rng_;
    uint32_t num_buckets_ = 0;
    size_t count_ = 0;
    uint64_t total_kicks_ = 0;
    Victim victim_;
    PackedArray<FP_BITS> slots_;
};

}  // namespace filters
