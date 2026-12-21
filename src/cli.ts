import { readFileSync } from "node:fs";
import { Engine } from "./engine.ts";

const [inputPath = "samples/input.json", configPath = "config/rules.json"] = process.argv.slice(2);
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

console.log(JSON.stringify(new Engine(read(configPath)).quote(read(inputPath)), null, 2));
