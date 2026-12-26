# Mapping the sequence determinants of constitutive activity in GPCRs

A [Quod](../../spec/SPEC.md) of Howard MK, Whiteman S, Rockefeller Grimes P, Macdonald C,
Manglik A, Coyote-Maestas W (2026), bioRxiv
[10.64898/2026.10.30.762644](https://doi.org/10.64898/2026.10.30.762644) (CC BY 4.0).
Reformatted by Quod; no values were changed.

| Table | Rows | Contents |
|---|---|---|
| `gpcrome_basal` | 946 | Basal cAMP score, rank, G protein coupling and curated evidence per GPCR construct |
| `gpr161_variants` | 10,927 | GPR161 deep mutational scan: cAMP signalling, abundance and surface expression |
| `gpr161_positions` | 528 | Per-position means, GPCRdb numbering and distance to the G protein |
| `gpr161_structure` | 508 | C-alpha coordinates from PDB 8SMV, derived by Quod |

Four graphs in `graphs/` re-express Figs 1 to 4. Build the page with:

```sh
quod-bio check examples/gpcr-basal-activity
quod-bio build examples/gpcr-basal-activity
```

Source data:
[GPCRome screen](https://github.com/matthewkarlhoward/2026_GPCRome_basal_cAMP/tree/0196f25a26b6c5b8ba14b963d075fda694fe4cc5)
([Zenodo](https://doi.org/10.5281/zenodo.23682602)) and
[GPR161 mutational scan](https://github.com/matthewkarlhoward/2026_GPR161_mutational_scan/tree/730a0a85284419fb7e506f708c106215f03b6e2e)
([Zenodo](https://doi.org/10.5281/zenodo.23682577)), both CC BY 4.0. Segment and generic numbers are
from GPCRdb (CC BY 4.0), coordinates from PDB 8SMV (Hoppe et al. 2024) and surface expression in
`gpcrome_basal` from Tedman et al. 2026 (CC BY 4.0). Every hand edit is listed in
`quod:curationNotes` in `ro-crate-metadata.json`.
