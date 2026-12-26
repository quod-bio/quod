# Culex pipiens complex: gene flow and annotation transfer artifacts

Quod Paper Package for Maire T, Maley E, Miller T, Kosinski K (2026), *Phylogenomic relationships
and gene content of four forms of the* Culex pipiens *(Diptera: Culicidae) complex*, bioRxiv
version 2, <https://doi.org/10.64898/2026.07.25.740720> (CC BY 4.0).

## Headline finding

The four mosquito forms fall into two lineages, (*molestus*, *pipiens*) and (*pallens*,
*quinquefasciatus*), with an excess of shared derived alleles across them that is consistent with
gene flow. Most apparent differences in gene content are artifacts of transferring one genome's
annotation to the others: of 792 absences implied by one-form gene groups, 91.4% were artifacts.

## Contents

| Path | What it is |
| --- | --- |
| `ro-crate-metadata.json` | Provenance, licences, tables, graphs and the curation audit trail |
| `preprint.json` | Verbatim abstract, body text and legends (no table bodies or references) |
| `PROMPT.md` | Starter prompt for an AI assistant |
| `graphs/shared-alleles.js` | Fig. 2a, 2d: rooted tree and D statistics; switch locus set and codon positions |
| `graphs/absence-tests.js` | Fig. 1c, 1d: every implied gene absence and how it tested; broken models by compartment |
| `graphs/synteny-dotplots.js` | Fig. 4: six pairwise dot plots; open one to read genes and inversions |
| `data/` | Tidy CSV and JSON tables with Frictionless schemas, plus two Newick trees |

| Table | Rows | One row is |
| --- | --- | --- |
| `gene_positions` | 66,843 | a gene on chromosome 1-3 in one assembly |
| `absence_events` | 4,987 | an orthogroup and a form that seems to lack it |
| `inversions` | 535 | an inversion in one genome pair |
| `gene_tree_splits` | 264 | a count of gene trees by topology and support |
| `d_statistics` | 16 | one ABBA-BABA test on one locus and site set |
| `orf_by_compartment` | 12 | a form and pangenome compartment |
| `synteny_pairs`, `protein_identity` | 6 each | a genome pair |
| `pangenome_compartments` | 4 | a compartment |
| `tree_support` | 2 | a sister pair on the rooted tree |

## Provenance

- Data: Zenodo record [23460827](https://doi.org/10.5281/zenodo.23460827), release v3.0, CC BY 4.0.
- Code and small tables: [`tylermaire/cx_pipiens_pangenome`](https://github.com/tylermaire/cx_pipiens_pangenome)
  at commit `595ca09084bb69f9301fda12d31ac03f41572cd9` (tag `v3.0`; code MIT).

## Read before reusing

- The bioRxiv API reports the version 1 title for version 2. This package uses the title on the
  version 2 page.
- Each form is represented by a single assembly. The ABBA-BABA tests cannot separate gene flow
  from ancestral population structure, or show its direction.
- Gene content rests on transferred annotations. Do not read cloud or shell counts as unique genes.

The full audit trail is in `quod:curationNotes`.
