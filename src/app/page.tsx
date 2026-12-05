import { Home } from "@/components/home/Home";
import { publicBaseUrl } from "@/lib/server/public-url";

export default function HomePage() {
  return <Home origin={publicBaseUrl()} />;
}
