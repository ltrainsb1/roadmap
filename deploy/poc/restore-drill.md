Restore the data volume from a snapshot, as the runbook's step 10 says, and time it. Do this on a spare server or in a quiet hour. Tick each box as you go and write what you found in a comment.

- [ ] Note the date of the newest backup in the backup bucket and the time of the newest snapshot of the data volume. The data you could lose (RPO) must be under 24 hours.
  - Newest backup (`mongo/<date>.archive.gz`):
  - Newest snapshot (start time):
- [ ] Start the clock. Restore the data volume from the newest snapshot by the runbook's "Restore the whole data volume from a snapshot" section (`deploy/poc/README.md`, step 10).
- [ ] Check that you can sign in, and that one roadmap opens with its items.
- [ ] Stop the clock. Write the time it took. The target (RTO) is 4 hours.
  - Time taken:
  - Within 4 hours: yes / no
- [ ] Write down anything in the runbook that was wrong, unclear or missing, and fix it in a pull request.
- [ ] Close this issue.
