// Names the contract cases a run left out and the variable each wanted, so a green run against a URL is not read as
// having judged them (contract/kit.ts).
import type { Reporter, TestModule } from "vitest/node";

export default class SkipReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    const skipped = new Map<string, string[]>();
    for (const module of modules) {
      for (const test of module.children.allTests("skipped")) {
        const why = test.meta().needs ? `${test.meta().needs} is unset` : "the case says so";
        skipped.set(why, [...(skipped.get(why) ?? []), `${module.relativeModuleId} > ${test.fullName}`]);
      }
    }
    for (const [why, names] of skipped) {
      console.log(`\nNot run, so nothing is known about them: ${names.length} cases, because ${why}`);
      for (const name of names) console.log(`  ${name}`);
    }
  }
}
