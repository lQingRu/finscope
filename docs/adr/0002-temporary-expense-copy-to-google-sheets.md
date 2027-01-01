---
status: accepted
---

# Temporary one-way copy of expenses to Google Sheets

Decided 2027-01-01. The owner tracked finances in a Google Sheet before FinScope and wants to dogfood FinScope while that sheet stays usable. The end state is FinScope only, so the copy must not drive drastic changes.

## Decisions

| Decision                                                                              | Reason or trade-off                                                                                                                 |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Expenses are entered only in FinScope and copied one way.                             | Editing both would let them drift apart.                                                                                            |
| Each expense is its own sheet row, replacing monthly totals per category.             | It matches how FinScope records expenses. The sheet gains a `Date` column and keeps `Month`, so its dashboard formulas still match. |
| Only variable expenses are copied.                                                    | The dashboard already counts regular expenses from their own tab.                                                                   |
| Copying is automatic and covers corrections and deletions of the rows FinScope wrote. | Hand-typed rows are never changed. Hand edits to FinScope's rows may be overwritten.                                                |
| The server uses a service account that the sheet is shared with.                      | The sheet belongs to a separate Google account, and the service account sees only what is shared with it.                           |
| Copying starts with expenses dated 1 January 2027. Older rows are not imported.       | A clean year boundary.                                                                                                              |
| No sync table or job queue. The copy is self-contained.                               | It is meant to be deleted.                                                                                                          |
| FinScope takes the sheet's expense categories and Need or Want.                       | These are lasting features, based on the owner's own history.                                                                       |
| Build order is categories, then the copy, then card accounts.                         | Dogfooding starts sooner. Until cards exist, card purchases are recorded against the paying bank account, so its balance runs low.  |

Investments were raised for a later round and are not covered here.

## Tickets

[#50](https://github.com/lQingRu/finscope/issues/50) categories, [#51](https://github.com/lQingRu/finscope/issues/51) copy, [#52](https://github.com/lQingRu/finscope/issues/52) Google setup, [#53](https://github.com/lQingRu/finscope/issues/53) card accounts.

## Retiring the copy

Delete the copying code and the regular-payment checkbox, and revoke the sheet share.
