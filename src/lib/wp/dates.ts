/** WordPress `date_gmt` format: UTC fields, `YYYY-MM-DDTHH:mm:ss`, no zone suffix. */
export function toWpDateGmt(d: Date): string {
  return d.toISOString().slice(0, 19);
}
