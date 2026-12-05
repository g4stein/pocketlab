import type { Metadata } from "next";

import { OrderConsole } from "@/components/order/OrderConsole";

export const metadata: Metadata = { title: "Order a mobile QA test" };

export default function OrderPage() {
  return <OrderConsole />;
}
