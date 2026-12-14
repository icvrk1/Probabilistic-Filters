// common.hpp — pomoćne funkcije za benchmark programe (generisanje
// podataka, mjerenje vremena, CSV izlaz).
#pragma once

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "filters/hash.hpp"

namespace bench {

// Skup S su neparni, a upiti van skupa parni 64-bitni brojevi: skupovi su
// disjunktni po konstrukciji, pa je svaki pozitivan odgovor za paran broj
// sigurno lažno pozitivan.
inline std::vector<uint64_t> member_keys(size_t n, uint64_t seed) {
    filters::SplitMix64 rng(seed);
    std::vector<uint64_t> v(n);
    for (auto& k : v) k = rng() | 1;
    return v;
}

inline std::vector<uint64_t> non_member_keys(size_t n, uint64_t seed) {
    filters::SplitMix64 rng(seed);
    std::vector<uint64_t> v(n);
    for (auto& k : v) k = rng() & ~uint64_t{1};
    return v;
}

// Upiti za ključeve iz skupa, nasumičnim redoslijedom (da ne bismo mjerili
// sekvencijalni, keš-prijateljski pristup).
inline std::vector<uint64_t> shuffled_sample(const std::vector<uint64_t>& keys, size_t q, uint64_t seed) {
    filters::SplitMix64 rng(seed);
    std::vector<uint64_t> v(q);
    for (auto& k : v) k = keys[rng() % keys.size()];
    return v;
}

inline double now_ns() {
    using namespace std::chrono;
    return static_cast<double>(duration_cast<nanoseconds>(steady_clock::now().time_since_epoch()).count());
}

// Sprječava kompajler da ukloni "beskorisne" upite iz petlje mjerenja.
inline void do_not_optimize(size_t value) { asm volatile("" : : "r"(value) : "memory"); }

template <class F>
size_t count_hits(const F& f, const std::vector<uint64_t>& queries) {
    size_t hits = 0;
    for (uint64_t k : queries) hits += f.contains(k);
    return hits;
}

inline double median(std::vector<double> v) {
    std::sort(v.begin(), v.end());
    return v[v.size() / 2];
}

class Csv {
public:
    Csv(const std::string& path, const std::string& header) : out_(path) {
        if (!out_) throw std::runtime_error("ne mogu otvoriti " + path);
        out_ << header << '\n';
    }
    template <class... T>
    void row(const T&... values) {
        bool first = true;
        ((out_ << (first ? "" : ",") << values, first = false), ...);
        out_ << '\n';
        out_.flush();
    }

private:
    std::ofstream out_;
};

}  // namespace bench
