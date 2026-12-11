import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot } from "codama";

for (const name of ["venue", "clearing", "truth"]) {
  const idl = JSON.parse(await readFile(new URL(`../idl/${name}.json`, import.meta.url)));
  await createFromRoot(rootNodeFromAnchor(idl)).accept(renderVisitor(
    fileURLToPath(new URL("../lib/generated", import.meta.url)),
    { generatedFolder: name, syncPackageJson: false },
  ));
}
