import type { Metadata } from "next";

import { OrderConsole } from "@/components/order/OrderConsole";

export const metadata: Metadata = { title: "Order test" };

export default function OrderPage() {
  return <OrderConsole />;
}
