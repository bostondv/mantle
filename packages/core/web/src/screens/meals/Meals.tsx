// Meals: phones get the schedule list full width, with the selected meal as its own screen (Narrow.tsx); wide screens get the
// schedule list beside the recipe (Wide.tsx).
import { useLayout } from '../../layout.ts';
import Narrow from './Narrow.tsx';
import Wide from './Wide.tsx';

export default function Meals() {
  return useLayout() === 'phone' ? <Narrow /> : <Wide />;
}
