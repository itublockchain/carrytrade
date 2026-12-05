import { FlowStory } from "./FlowStory";
import { Hero, LiveStrip } from "./Hero";
import { BrandOutro } from "./scroll";
import { FinalCta, LandingNav, RateMap, Safety, Sentence } from "./Sections";

export function Landing() {
  return (
    <div className="relative">
      <LandingNav />
      <main>
        <Hero />
        <LiveStrip />
        <FlowStory />
        <Sentence />
        <RateMap />
        <Safety />
        <FinalCta />
      </main>
      <BrandOutro />
    </div>
  );
}
