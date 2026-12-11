import fixture from "../dcx/dcx_prints.json";

export const prints = fixture.prints.map((print) => {
  if (!Number.isSafeInteger(print.value)) throw new Error("Fixture price exceeds safe JSON precision.");
  return { period: print.period, sequence: BigInt(print.sequence), value: BigInt(print.value) };
});

export const sources = [
  { label: "Data center construction", url: fixture.sources.construction.url },
  { label: "Microsoft", url: fixture.sources.msft_fy.url },
  { label: "Amazon", url: fixture.sources.amzn.url },
  { label: "Alphabet", url: fixture.sources.googl.url },
  { label: "Meta", url: fixture.sources.meta.url },
  { label: "Commercial electricity", url: fixture.sources.electricity.url },
];
