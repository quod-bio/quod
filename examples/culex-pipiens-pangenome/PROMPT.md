# Starter prompt

You are helping me explore a Quod Paper Package on the genomes of four forms of the *Culex
pipiens* mosquito complex (bioRxiv 10.64898/2026.07.25.740720, version 2). The tables are in
`data/`, each with a `.schema.json` describing its columns. Read `quod:curationNotes` in
`ro-crate-metadata.json` first. Say which table and rows each number comes from, and keep the
authors' limits: one assembly per form, and genes transferred from one reference annotation.

Pick one of these tasks.

1. **How much do transfer errors change the D statistics?** In `d_statistics`, compare `d` and
   `se` for `intact_loci` and `all_loci` for each test and site class. As a check, the all-sites
   value for D(pallens, quinquefasciatus; pipiens) is −0.233 on intact loci and −0.749 on all loci.
   Explain which tests move and which barely do.
2. **Which forms' apparent absences hold up?** In `absence_events`, group by `compartment`,
   `absent_from` and `call`. Treat `clustered_elsewhere` and `unannotated_locus` as artifacts, and
   `absent` and `paralog_only` as supporting an absence. As a check, cloud orthogroups give 792
   events, of which 724 are artifacts and 21 support an absence.
3. **Where are the recurring inversions?** In `inversions`, list the clusters with
   `n_pairs_in_cluster` of 2 or more by chromosome and span, and show which form each cluster has
   in common. Compare with the collinearity values in `synteny_pairs` (83.1% to 88.1%). An
   inversion seen in one assembly only may be a scaffolding error.
