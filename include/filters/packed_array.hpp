// packed_array.hpp — niz od N vrijednosti po BITS bita, gusto spakovanih.
//
// Cuckoo i Xor filter čuvaju "otiske" (fingerprints) od f bita. Da bi
// zauzeće memorije bilo tačno f bita po slotu (a ne zaokruženo na 8/16),
// otiske pakujemo bit do bita. Za f = 8, 16, 32 element zauzima cijele
// bajtove pa ga čitamo direktno; za ostale širine čitamo 8 bajtova sa
// neporavnate adrese i izdvajamo potrebne bite.
//
//   element:   |  0  |  1  |  2  | ...      (svaki po BITS bita)
//   bit:        0     BITS  2·BITS          element i počinje na bitu i·BITS
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

// Raspored bita (element i na nižim bitima od elementa i+1 unutar riječi)
// važi samo na little-endian procesorima (x86, ARM u uobičajenom režimu).
#if defined(__BYTE_ORDER__) && __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "PackedArray pretpostavlja little-endian procesor"
#endif

namespace filters {

template <unsigned BITS>
class PackedArray {
    static_assert(BITS >= 1 && BITS <= 32, "podržane širine su 1..32 bita");

public:
    using value_type = uint32_t;
    static constexpr unsigned kBits = BITS;
    static constexpr value_type kMask =
        BITS == 32 ? 0xffffffffu : static_cast<value_type>((1u << BITS) - 1);

    PackedArray() = default;
    explicit PackedArray(size_t n) { resize(n); }

    // Novi niz od n nula. +8 bajtova rezerve: čitanje 8 bajtova od bilo kojeg
    // elementa (i posljednjeg) ostaje u granicama niza.
    void resize(size_t n) {
        size_ = n;
        bytes_.assign(size_in_bytes() + 8, 0);
    }

    size_t size() const noexcept { return size_; }

    // Stvarno zauzeće podataka u bajtovima (bez rezerve za neporavnato čitanje).
    size_t size_in_bytes() const noexcept { return (size_ * BITS + 7) / 8; }

    value_type get(size_t i) const noexcept {
        if constexpr (kWholeBytes) {
            value_type v = 0;
            std::memcpy(&v, bytes_.data() + i * kBytesPerElement, kBytesPerElement);
            return v;
        } else {
            return static_cast<value_type>(load_word(i) & kMask);
        }
    }

    void set(size_t i, value_type v) noexcept {
        v &= kMask;
        if constexpr (kWholeBytes) {
            std::memcpy(bytes_.data() + i * kBytesPerElement, &v, kBytesPerElement);
        } else {
            const size_t bit = first_bit(i);
            const unsigned shift = offset_in_byte(bit);
            uint64_t word = read_u64(byte_of(bit));
            word &= ~(uint64_t{kMask} << shift);  // obriši staru vrijednost elementa
            word |= uint64_t{v} << shift;         // upiši novu na isto mjesto
            write_u64(byte_of(bit), word);
        }
    }

    // 64-bitna riječ koja počinje elementom i (element i je na najnižim bitima).
    // Pouzdano je barem 57 bita: pročitamo 64, a odbacimo najviše 7 bita
    // koji pripadaju prethodnom elementu u istom bajtu.
    uint64_t load_word(size_t i) const noexcept {
        const size_t bit = first_bit(i);
        return read_u64(byte_of(bit)) >> offset_in_byte(bit);
    }

private:
    static constexpr bool kWholeBytes = BITS == 8 || BITS == 16 || BITS == 32;
    static constexpr size_t kBytesPerElement = BITS / 8;

    static constexpr size_t first_bit(size_t i) noexcept { return i * BITS; }       // gdje počinje element i
    static constexpr size_t byte_of(size_t bit) noexcept { return bit >> 3; }        // bajt u kojem je bit
    static constexpr unsigned offset_in_byte(size_t bit) noexcept { return bit & 7; } // pozicija bita u bajtu

    // memcpy je standardni (i jednako brz) način za neporavnato čitanje/pisanje.
    uint64_t read_u64(size_t byte) const noexcept {
        uint64_t word;
        std::memcpy(&word, bytes_.data() + byte, 8);
        return word;
    }
    void write_u64(size_t byte, uint64_t word) noexcept { std::memcpy(bytes_.data() + byte, &word, 8); }

    size_t size_ = 0;
    std::vector<uint8_t> bytes_;
};

}  // namespace filters
