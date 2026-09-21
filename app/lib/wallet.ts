import type { EIP1193Provider } from "viem";
export type PreparedProposal = {
  to: `0x${string}`;
  data: `0x${string}`;
  chainId: number;
  proposalId: string;
  cid: string;
  authorSpaceId: string;
  spaceId: string;
};
declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}
/** Only invoked by the explicit wallet button; never by a background check. */
export async function submitProposal(
  proposal: PreparedProposal,
  beforeSend: () => Promise<void>,
) {
  if (!window.ethereum)
    throw new Error(
      "Connect an Ethereum wallet in this browser to submit the proposal, or export the reviewed edit.",
    );
  const [
    { createWalletClient, custom },
    { createGeoWalletClient, GeoTestnetConfig },
  ] = await Promise.all([import("viem"), import("@geoprotocol/geo-sdk")]);
  if (proposal.chainId !== GeoTestnetConfig.chain?.id)
    throw new Error("The prepared proposal uses an unexpected network.");
  const provider = window.ethereum;
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  if (!accounts[0]) throw new Error("No wallet account was selected.");
  const chain = {
    id: GeoTestnetConfig.chain.id,
    name: GeoTestnetConfig.chain.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [GeoTestnetConfig.chain.rpcUrl!] } },
  };
  const signer = createWalletClient({
    account: accounts[0],
    chain,
    transport: custom(provider),
  });
  const chainId = await signer.getChainId();
  if (chainId !== chain.id) await signer.switchChain({ id: chain.id });
  const wallet = await createGeoWalletClient({
    signer,
    network: GeoTestnetConfig,
  });
  if (!wallet.account)
    throw new Error("The Geo wallet account could not be initialized.");
  // Persist an uncertain state before sending. A closed tab must not enable an
  // automatic retry of a transaction whose outcome is not yet known.
  await beforeSend();
  return await wallet.sendTransaction({
    account: wallet.account,
    chain: wallet.chain,
    to: proposal.to,
    data: proposal.data,
  });
}
