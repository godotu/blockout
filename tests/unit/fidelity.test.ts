import {describe,expect,it} from 'vitest'
import {ShotEvaluator} from '../../src/engine/evaluate'
import {createProject} from '../../src/engine/schema'
import {lastFrameTime,wallAdvisory} from '../../src/engine/wall-advisory'
import type {ActorMark} from '../../src/engine/types'

describe('authored rotation and visibility',()=>{
  it('uses an absolute rotation while moving only when authored and keeps step visibility',()=>{
    const doc=createProject('fixture'), scene=doc.scenes[0]!, shot=scene.shots[0]!
    const transform={position:{x:0,y:0,z:0},rotationY:0,scale:1}
    scene.entities=[{id:'actor',name:'Actor',assetId:'person.man',transform,visible:false}]
    const marks:ActorMark[]=[{id:'a',time:0,hold:0,easeIn:0,easeOut:0,position:transform.position,gait:'walk',
      rotation:{x:0,y:0,z:0},visible:false},
    {id:'b',time:2,hold:0,easeIn:0,easeOut:0,position:{x:0,y:0,z:2},gait:'walk',
      rotation:{x:.5,y:1,z:0},visible:true}]
    scene.blocking[0]!.tracks=[{entityId:'actor',marks}]
    const player=new ShotEvaluator(scene,shot)
    expect(player.evaluate(1).entities[0]).toMatchObject({heading:.5,rotationX:.25,visible:false})
    expect(player.evaluate(2).entities[0]).toMatchObject({heading:1,visible:true})
    for(const mark of marks)delete mark.rotation
    expect(Math.abs(new ShotEvaluator(scene,shot).evaluate(1).entities[0]!.heading)).toBeCloseTo(Math.PI)
  })
  it('only warns when the center and majority of the nearby ending view hit wall geometry',()=>{
    const t=lastFrameTime(30,24), wall={entityId:'wall',name:'Back wall',wall:true,distance:3.85}
    expect(wallAdvisory(t,()=>wall)).toMatchObject({timeSec:719/24,entityName:'Back wall',coveredRays:9})
    expect(wallAdvisory(t,(x,y)=>x===0&&y===0?undefined:wall)).toBeUndefined()
    expect(wallAdvisory(t,()=>({...wall,distance:24}))).toBeUndefined()
    expect(wallAdvisory(t,(x,y)=>y===-.5?undefined:x===.5?{...wall,entityId:'adjacent'}:wall))
      .toMatchObject({entityId:'wall',coveredRays:6})
  })
})
