import TradingPage from "../../../../src/trading/TradingPage";

export const instant = false;

export default async function Page({ params }) {
  const { symbol } = await params;
  return <TradingPage key={symbol} symbol={symbol} />;
}
