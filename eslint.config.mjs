import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Repo safety rules. Each one replaces a sentence that used to live in the docs.

/** Secrets are server-only: no code may read a NEXT_PUBLIC_ variable. */
const NO_NEXT_PUBLIC_ENV = {
  selector: "MemberExpression[object.type='MemberExpression'][object.object.name='process'][object.property.name='env'][property.name=/^NEXT_PUBLIC_/]",
  message: "Every PocketLab variable is server-only. Do not read NEXT_PUBLIC_* (it is inlined into the browser bundle).",
};

/** Browser code signs (EIP-3009, EIP-191) but never broadcasts: a browser send would carry no attribution tag. */
const NO_BROWSER_SEND = [
  { selector: "CallExpression[callee.property.name=/^(sendTransaction|writeContract|sendRawTransaction)(Sync)?$/]", message: "Browser code never sends transactions. Send from the server through Altana execute() or the tagged client in src/lib/attribution.ts." },
];

const NO_DEFAULT_X402_ASSET = {
  name: "@x402/evm",
  importNames: ["getDefaultAsset"],
  message: "getDefaultAsset() returns USDC on Celo. Pass the asset, amount and EIP-712 domain explicitly (see X402_ASSETS in src/lib/celo-config.ts).",
};

const NO_UNTAGGED_WALLET_CLIENT = {
  name: "viem",
  importNames: ["createWalletClient"],
  message: "Untagged transactions are never credited. Use createAttributedWalletClient from src/lib/attribution.ts, or Altana execute().",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.{ts,tsx}", "scripts/**/*.ts", "tests/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { paths: [NO_UNTAGGED_WALLET_CLIENT, NO_DEFAULT_X402_ASSET] }],
      "no-restricted-syntax": ["error", NO_NEXT_PUBLIC_ENV],
    },
  },
  {
    // The two allowed wallet-client factories: the tagged server client and the
    // browser signer (which may only sign, enforced below).
    files: ["src/lib/attribution.ts", "src/lib/client/wallet.ts"],
    rules: { "no-restricted-imports": ["error", { paths: [NO_DEFAULT_X402_ASSET] }] },
  },
  {
    files: ["src/lib/client/**/*.{ts,tsx}", "src/components/**/*.{ts,tsx}", "src/app/**/page.tsx"],
    rules: { "no-restricted-syntax": ["error", NO_NEXT_PUBLIC_ENV, ...NO_BROWSER_SEND] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
