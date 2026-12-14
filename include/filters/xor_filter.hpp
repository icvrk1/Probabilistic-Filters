// xor_filter.hpp — Xor filter (Graf & Lemire, 2020).
//
// Statički filter: gradi se jednom iz poznatog skupa ključeva S i kasnije se
// ne mijenja. Struktura je niz B od c ≈ 1.23·n otisaka od po f bita,
// podijeljen u tri bloka jednake dužine. Svaki ključ x ima tri pozicije
// h0(x), h1(x), h2(x) — po jednu u svakom bloku — i vrijedi
//
//     fp(x) = B[h0(x)] XOR B[h1(x)] XOR B[h2(x)]      za svako x ∈ S.
//
// Upit je zato samo tri pristupa memoriji i dva XOR-a. Za x ∉ S jednakost
// važi slučajno, sa vjerovatnoćom 2^{-f}; zauzeće je 1.23·f bita po ključu.
//
// Izgradnja ("peeling", ljuštenje 3-uniformnog hipergrafa):
//   1. Svaki ključ je hiperivica koja spaja svoje tri pozicije.
//   2. Ponavljamo: nađi poziciju koju koristi tačno jedan ključ, skini taj
//      ključ i zapamti (ključ, pozicija) na stek.
//   3. Ako su skinuti svi ključevi, otiske dodjeljujemo obrnutim redom
//      steka: pozicija ključa je slobodna, pa je biramo tako da jednakost
//      iznad važi. Za c ≥ 1.23·n ljuštenje uspijeva s velikom vjerovatnoćom;
//      ako ne uspije, pokušamo ponovo s drugim seed-om.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "hash.hpp"
#include "packed_array.hpp"

namespace filters {

template <unsigned FP_BITS>
class XorFilter {
    static_assert(FP_BITS >= 1 && FP_BITS <= 32, "otisak mora imati 1..32 bita");

public:
    static constexpr unsigned kFingerprintBits = FP_BITS;
    // Parametri izgradnje. Podrazumijevane vrijednosti su one iz rada;
    // ostale se koriste samo u eksperimentima (npr. prag c/n ≈ 1.22).
    struct BuildOptions {
        uint64_t seed = 0x5eed'0000'0000'0001ULL;
        double capacity_factor = 1.23;  // c = capacity_factor * n + 32
        unsigned max_attempts = 100;    // broj pokušaja s različitim seed-om
    };

    // Gradi filter iz skupa ključeva. Duplikati su dozvoljeni (uklanjaju se
    // automatski ako ometaju izgradnju). Baca izuzetak ako izgradnja ne uspije.
    static XorFilter build(const std::vector<uint64_t>& keys, BuildOptions options) {
        XorFilter f;
        if (!f.construct(keys, options)) throw std::runtime_error("Xor filter: izgradnja nije uspjela");
        return f;
    }
    static XorFilter build(const std::vector<uint64_t>& keys) { return build(keys, BuildOptions{}); }
    static XorFilter build(const std::vector<uint64_t>& keys, uint64_t seed) {
        BuildOptions o;
        o.seed = seed;
        return build(keys, o);
    }

    // Kao build(), ali vraća prazan optional ako ljuštenje ne uspije
    // (neispravni parametri i dalje bacaju std::invalid_argument).
    static std::optional<XorFilter> try_build(const std::vector<uint64_t>& keys, BuildOptions options) {
        XorFilter f;
        if (!f.construct(keys, options)) return std::nullopt;
        return f;
    }

    bool contains(uint64_t key) const noexcept {
        const uint64_t h = mix64(key, seed_);
        return fingerprint(h) == xor_of_cells(positions(h));
    }

    double theoretical_fpr() const noexcept { return std::ldexp(1.0, -static_cast<int>(FP_BITS)); }
    size_t size_in_bytes() const noexcept { return table_.size_in_bytes(); }
    size_t count() const noexcept { return count_; }
    size_t capacity() const noexcept { return table_.size(); }
    unsigned build_attempts() const noexcept { return attempts_; }
    std::string name() const { return "Xor" + std::to_string(FP_BITS); }

private:
    // Filter bez tabele nije ispravan (upit bi čitao van niza), pa se pravi
    // isključivo kroz build() / try_build().
    XorFilter() = default;

    // Nakon ovoliko neuspjelih pokušaja provjerimo ima li duplikata u ulazu.
    static constexpr unsigned kDedupAfterFailures = 2;

    // ---- Heširanje ključa ----------------------------------------------------

    struct Positions {
        uint32_t h0, h1, h2;  // po jedna ćelija u svakom od tri bloka
    };

    // f bita otiska; XOR polovina hash-a da bi otisak zavisio od svih 64 bita.
    static uint32_t fingerprint(uint64_t h) noexcept {
        return static_cast<uint32_t>(h ^ (h >> 32)) & PackedArray<FP_BITS>::kMask;
    }

    // Tri pozicije iz jednog 64-bitnog hash-a: rotacije daju tri različita
    // 32-bitna "pogleda" na hash, a svaki se preslika u svoj blok.
    Positions positions(uint64_t h) const noexcept {
        return {cell_in_block(low32(h), 0), cell_in_block(low32(rotl64(h, 21)), 1),
                cell_in_block(low32(rotl64(h, 42)), 2)};
    }

    uint32_t cell_in_block(uint32_t hash, uint32_t block) const noexcept {
        return block * block_length_ + reduce32(hash, block_length_);
    }

    uint32_t xor_of_cells(const Positions& p) const noexcept {
        return table_.get(p.h0) ^ table_.get(p.h1) ^ table_.get(p.h2);
    }

    // ---- Izgradnja -----------------------------------------------------------

    // Pomoćna ćelija za ljuštenje: broj ključeva koji koriste poziciju i XOR
    // njihovih hash-eva. Trik: kada ostane tačno jedan ključ, XOR je baš
    // njegov hash — pa znamo KOJI je to ključ bez čuvanja liste ključeva.
    // Oba polja su u istoj strukturi da bi jedan pristup = jedan keš promašaj.
    struct PeelCell {
        uint64_t xor_of_hashes = 0;
        uint32_t key_count = 0;
    };

    // Jedan korak ljuštenja: ključ (predstavljen hash-om) i ćelija iz koje je skinut.
    struct PeeledKey {
        uint64_t hash;
        uint32_t cell;
    };

    bool construct(const std::vector<uint64_t>& input, const BuildOptions& options) {
        // Pozitivan oblik uslova odbacuje i NaN, za koji su sva poređenja netačna.
        if (!(options.capacity_factor > 0) || !std::isfinite(options.capacity_factor))
            throw std::invalid_argument("capacity_factor mora biti konačan broj > 0");

        const std::vector<uint64_t>* keys = &input;
        std::vector<uint64_t> unique_keys;
        allocate(keys->size(), options.capacity_factor);

        std::vector<PeeledKey> order;
        SplitMix64 seeds(options.seed);
        for (attempts_ = 1; attempts_ <= options.max_attempts; ++attempts_) {
            seed_ = seeds.next();  // novi seed = nove hiperivice
            if (peel(*keys, order)) {
                assign_fingerprints(order);
                count_ = keys->size();
                return true;
            }
            // Duplikati daju identične hiperivice i ljuštenje tada nikad ne
            // uspijeva. Nakon dva neuspjeha ih jednom uklonimo (O(n log n))
            // i tabelu dimenzionišemo prema broju različitih ključeva.
            if (attempts_ == kDedupAfterFailures && keys == &input) {
                unique_keys = sorted_unique(input);
                keys = &unique_keys;
                allocate(keys->size(), options.capacity_factor);
            }
        }
        return false;
    }

    // c = capacity_factor · n + 32 ćelija (Graf & Lemire), zaokruženo nadolje
    // na višekratnik od 3 da bi tri bloka bila jednake dužine.
    void allocate(size_t n, double capacity_factor) {
        const double cells = 32 + capacity_factor * static_cast<double>(n);
        if (cells > 4294967295.0) throw std::length_error("previše ključeva za 32-bitni indeks");
        const size_t capacity = (static_cast<size_t>(cells) / 3) * 3;
        block_length_ = static_cast<uint32_t>(capacity / 3);
        table_.resize(capacity);
    }

    // Ljuštenje hipergrafa za trenutni seed_. Vraća true ako su skinuti svi
    // ključevi; `order` je tada redoslijed skidanja.
    bool peel(const std::vector<uint64_t>& keys, std::vector<PeeledKey>& order) const {
        std::vector<PeelCell> cells(table_.size());
        order.clear();
        order.reserve(keys.size());

        // 1. Svaki ključ je hiperivica: upišemo ga u njegove tri ćelije.
        for (uint64_t key : keys) {
            const uint64_t h = mix64(key, seed_);
            const Positions p = positions(h);
            for (uint32_t c : {p.h0, p.h1, p.h2}) add_key(cells[c], h);
        }

        // 2. Ćelije sa tačno jednim ključem su "listovi": odatle kreće ljuštenje.
        std::vector<uint32_t> leaves;
        leaves.reserve(cells.size());
        for (uint32_t c = 0; c < cells.size(); ++c)
            if (cells[c].key_count == 1) leaves.push_back(c);

        // 3. Skidamo ključ iz lista; njegove ostale ćelije gube po jedan ključ i
        //    tako mogu postati novi listovi (lančana reakcija).
        while (!leaves.empty()) {
            const uint32_t c = leaves.back();
            leaves.pop_back();
            if (cells[c].key_count != 1) continue;  // u međuvremenu je ostala prazna
            const uint64_t h = cells[c].xor_of_hashes;  // jedini preostali ključ u ćeliji
            order.push_back({h, c});
            const Positions p = positions(h);
            for (uint32_t other : {p.h0, p.h1, p.h2}) {
                remove_key(cells[other], h);
                if (cells[other].key_count == 1) leaves.push_back(other);
            }
        }
        return order.size() == keys.size();  // inače je ostalo "jezgro" koje se ne da oljuštiti
    }

    static void add_key(PeelCell& cell, uint64_t hash) noexcept {
        ++cell.key_count;
        cell.xor_of_hashes ^= hash;
    }
    static void remove_key(PeelCell& cell, uint64_t hash) noexcept {
        --cell.key_count;
        cell.xor_of_hashes ^= hash;  // XOR je sam sebi inverz: x ^ h ^ h = x
    }

    // Dodjela otisaka obrnutim redom ljuštenja. Kada dođemo do ključa x
    // (skinutog iz ćelije c):
    //   * ključevi skinuti POSLIJE x ne koriste c (x je tada bio jedini u c),
    //     a već su obrađeni — upis u B[c] ne kvari njihovu jednakost;
    //   * ključevi skinuti PRIJE x biće obrađeni kasnije i uzeće B[c] u obzir.
    // B[c] je još 0, pa XOR sve tri ćelije = XOR preostale dvije, i biramo
    // B[c] = fp(x) ^ B[druga] ^ B[treća], čime fp(x) = B[h0] ^ B[h1] ^ B[h2].
    void assign_fingerprints(const std::vector<PeeledKey>& order) {
        for (auto it = order.rbegin(); it != order.rend(); ++it)
            table_.set(it->cell, fingerprint(it->hash) ^ xor_of_cells(positions(it->hash)));
    }

    static std::vector<uint64_t> sorted_unique(std::vector<uint64_t> keys) {
        std::sort(keys.begin(), keys.end());
        keys.erase(std::unique(keys.begin(), keys.end()), keys.end());
        return keys;
    }

    uint64_t seed_ = 0;
    uint32_t block_length_ = 0;
    size_t count_ = 0;
    unsigned attempts_ = 0;
    PackedArray<FP_BITS> table_;
};

}  // namespace filters
