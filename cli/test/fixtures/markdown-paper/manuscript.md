---
note: frontmatter is ignored; ro-crate-metadata.json holds the metadata
---

## Abstract

We describe how Shannon entropy summarises the variability of each position in a short sequence motif. This is a worked example with invented frequencies, written to exercise every feature of a Quod manuscript.

## Introduction

A position with one dominant base carries little uncertainty, while a position with four equally likely bases carries the most.[^bits] Equations are typeset when the page is built: mass and energy are related by $E = mc^2$, and a price of $5 or $10 stays ordinary text.

### Notation

For a position $i$ with base frequencies $p_i$, entropy is measured in bits:

$$\hat{H} = -\sum_i p_i \log_2 p_i$$

#### Bounds

With four bases the entropy satisfies

$$
0 \le \hat{H} \le \log_2 4 = 2
$$

## Results

### Entropy varies along the motif

![Entropy of each position, computed from the base frequencies in Table 1.](graphs/fig1.js)

The third position is maximally variable and the first and seventh are nearly invariant (Table 1).

| Position | Dominant base | Entropy (bits) |
| ---: | :---: | ---: |
| 1 | A | 0.242 |
| 3 | none | 2.000 |
| 7 | G | 0.242 |

### Workflow

![The three steps from aligned sites to entropy.](assets/pipeline.png)

## Methods

1. Count each base at each position.
2. Divide by the number of sites.
3. Apply the [definition of entropy](#notation).

The computation is short:

```python
import math

def entropy(frequencies):
    return -sum(p * math.log2(p) for p in frequencies if p > 0)
```

> Frequencies of zero contribute nothing, because $p \log p \to 0$.

---

## Data availability

The frequencies are in [`data/site_entropy.csv`](data/site_entropy.csv).

[^bits]: One bit is the uncertainty of a fair coin toss.
