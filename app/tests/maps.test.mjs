import {test} from 'node:test';import assert from 'node:assert/strict';
import {cleanAddress,parseSuggestions,addressFromPlace,routeText,routeKey} from '../src/maps.ts';

test('Google suggestions are read safely; ", USA" is dropped',()=>{
 const json={suggestions:[{placePrediction:{placeId:'p1',text:{text:'525 N Ave, Plano, TX 75074, USA'},structuredFormat:{mainText:{text:'525 N Ave'},secondaryText:{text:'Plano, TX 75074, USA'}}}},{queryPrediction:{text:{text:'pizza'}}},{placePrediction:{text:{text:'no id'}}}]};
 assert.deepEqual(parseSuggestions(json),[{placeId:'p1',full:'525 N Ave, Plano, TX 75074',main:'525 N Ave',secondary:'Plano, TX 75074'}]);
 assert.deepEqual(parseSuggestions({error:{}}),[]);assert.deepEqual(parseSuggestions(null),[]);
 assert.equal(cleanAddress(' 1 Elm St, Dallas, TX 75201, United States '),'1 Elm St, Dallas, TX 75201')});
test('A picked business keeps its name; a street address does not repeat it',()=>{
 assert.equal(addressFromPlace({formattedAddress:'4800 Preston Rd, Frisco, TX 75034, USA',displayName:{text:'Public Storage'},types:['storage','establishment','point_of_interest']},'x'),'Public Storage, 4800 Preston Rd, Frisco, TX 75034');
 assert.equal(addressFromPlace({formattedAddress:'525 N Ave, Plano, TX 75074, USA',displayName:{text:'525 N Ave'},types:['premise']},'x'),'525 N Ave, Plano, TX 75074');
 assert.equal(addressFromPlace({},'typed text'),'typed text','falls back to the suggestion text')});
test('Route summary and change detection',()=>{
 assert.equal(routeText(58.5,85),'58.5 mi round trip · about 1h 25m of driving');assert.equal(routeText(12.1,40),'12.1 mi round trip · about 40 min of driving');
 assert.equal(routeKey([' 1 Elm  St ','9 OAK ave']),routeKey(['1 elm st','9 oak ave']),'spacing and capitals do not trigger a new lookup');
 assert.notEqual(routeKey(['1 Elm St','9 Oak Ave']),routeKey(['9 Oak Ave','1 Elm St']),'a different order is a different route')});
